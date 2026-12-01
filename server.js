// v2
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import PDFParser from 'pdf-parse';
import { extractBookings } from './parser.js';
import { renderHubMap, HUB_MAP_CSS, HUB_MONITORS } from './hub-map.js';
import { THEME_VARS, HUB_THEME_VARS, PIE_CHART_COLORS } from './theme.js';
import {
  fetchReleaseStats,
  computeTimeServed,
  formatBooked,
  formatReleased,
  normalizeReleaseType,
  resolveReleaseTypeCode,
  normalizeCharge,
  categorizeChargeType,
  extractDateFromLine
} from './roster-data.js';
import {
  parseBookingDate,
  toIsoDateTime,
  extractLabeledDate,
  formatShortDateTime,
  formatMinutes,
  parseTimeServed,
  daysBetween,
  isMidnight,
  formatDatePST,
  summarizeTimeToPostByBail,
  normalizeName,
  severityFromCodes,
  summarizeHoldsByGroup,
  SEVERITY_LABELS
} from './utils.js';
import {
  PORT,
  PDF_URL,
  STORAGE_DIR,
  SIBLING_MONITORS,
  HUB_TOTALS_EXCLUDED,
  DOC_STATUS_URL,
  RELEASE_TYPE_NAMES
} from './config.js';
import { requireAdminKey } from './middleware.js';
import { gaHead } from './analytics.js';
import adminRouter from './routes/admin.js';
import { createContactRouter } from './routes/contact.js';
import { insertEventsFromLine, getAllEventLines, getAllReleases, getReleasesWithBookingDate, recordBookingCharges, getBookingChargeCodes } from './events.js';
import { archiveRawPdf } from './pdf-archive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const HISTORY_WINDOW_DAYS = 7;
const MAX_PLAUSIBLE_CUSTODY_DAYS = 180;
// Ceiling for a parsed time-served duration to be treated as real rather than
// a parsing artifact. 5 years (2,628,000 minutes) — long enough to admit
// genuine long stays (e.g. a 621-day hold), short enough to still catch
// garbage. One constant used at every inline ceiling check in this file, so
// there's a single place to change instead of independently-drifting copies.
const PLAUSIBLE_TIME_SERVED_CEILING_MINS = 2628000;

const app = express();
app.use('/fonts', express.static(path.join(__dirname, 'fonts')));
app.use('/api/admin', requireAdminKey);
app.use('/api/debug', requireAdminKey);
// Deepstats lists individual people by name (bail, holds, frequent flyers),
// so it's admin-only rather than public like /api/history and /api/stats.
app.use('/api/deepstats', requireAdminKey);
app.use(adminRouter);
app.use(createContactRouter());

// ── Sibling monitors (wajaildata.org hub totals) ──────────────────────────
const SIBLING_CACHE_TTL_MS = 5 * 60 * 1000;
const siblingCache = {}; // name -> { inCustody, changes, fetchedAt }

async function fetchJson(url, ms) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  return res.ok ? res.json() : null;
}

// Each change-log entry is one booking; a released entry represents both a
// booked and a released change, matching how Mason's own change log counts
// BOOKED + RELEASED lines for the same person.
const countChanges = log => log.reduce((sum, e) => sum + (e.status === 'released' ? 2 : 1), 0);

async function fetchSiblingMonitor(monitor) {
  // Most monitors publish data/status.json and data/change_log.json. A
  // monitor covering several jails (King) lists them in `sources` and
  // publishes one pair per jail under data/<source>/.
  const bases = monitor.sources ? monitor.sources.map(id => `${monitor.base}/${id}`) : [monitor.base];
  const results = await Promise.all(bases.map(async b => {
    // Settled separately: a slow multi-MB change log must not lose the count.
    const [status, log] = await Promise.allSettled([
      fetchJson(`${b}/status.json`, 4000),
      fetchJson(`${b}/change_log.json`, 10000),
    ]);
    return {
      inCustody: status.status === 'fulfilled' ? status.value?.inCustody : undefined,
      log: log.status === 'fulfilled' ? log.value : null,
    };
  }));

  const prev = siblingCache[monitor.name];
  const counts = results.map(r => r.inCustody);
  // Only trust a total when every source answered: a partial sum would
  // quietly undercount. Otherwise keep the last good total, and with none
  // cached leave the monitor out so the hub says "count unavailable", not 0.
  if (!counts.every(n => typeof n === 'number')) {
    console.error(`Failed to fetch ${monitor.name} monitor stats: ${counts.filter(n => typeof n !== 'number').length} of ${counts.length} source(s) gave no count`);
    return;
  }
  const inCustody = counts.reduce((a, b) => a + b, 0);
  const logs = results.map(r => r.log);
  // Pacific and Wahkiakum publish no change log; keep any earlier figure.
  const changes = logs.every(Array.isArray)
    ? logs.reduce((sum, log) => sum + countChanges(log), 0)
    : (prev?.changes ?? 0);

  siblingCache[monitor.name] = { inCustody, changes, fetchedAt: Date.now() };
}

// State prison population for the hub's stats table (cached like siblings).
const docCache = { total: null, fetchedAt: 0 };
async function getDocTotal() {
  if (Date.now() - docCache.fetchedAt > SIBLING_CACHE_TTL_MS) {
    try {
      const d = await fetchJson(DOC_STATUS_URL, 4000);
      if (typeof d?.totalInmates === 'number') docCache.total = d.totalInmates;
      docCache.fetchedAt = Date.now();
    } catch (e) {
      console.error('Failed to fetch WA DOC total:', e.message);
    }
  }
  return docCache.total;
}

async function getSiblingTotals() {
  const now = Date.now();
  const stale = SIBLING_MONITORS.filter(
    m => !siblingCache[m.name] || now - siblingCache[m.name].fetchedAt > SIBLING_CACHE_TTL_MS
  );
  if (stale.length > 0) {
    await Promise.all(stale.map(fetchSiblingMonitor));
  }

  let inCustody = 0, changes = 0;
  const byBase = {}; // monitor data base url -> in-custody count, for the hub list
  for (const m of SIBLING_MONITORS) {
    const c = siblingCache[m.name];
    if (c) { inCustody += c.inCustody; changes += c.changes; byBase[m.base] = c.inCustody; }
  }
  return { inCustody, changes, byBase };
}

// Ensure storage directory exists
function ensureStorageDir() {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
  }
}
ensureStorageDir();

// Changelog endpoint for frontend
app.get('/api/changelog', (req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, noarchive');
  try {
    const log = getAllEventLines({ windowDays: HISTORY_WINDOW_DAYS, maxCustodyDays: MAX_PLAUSIBLE_CUSTODY_DAYS }).join('\n');
    res.json({ success: true, log });
  } catch (error) {
    console.error('Changelog error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Google Search Console site verification file
app.get('/googlec9ac8322870b2d46.html', (req, res) => {
  res.type('text/plain').send('google-site-verification: googlec9ac8322870b2d46.html');
});

// Redirect root to status
app.get('/', (req, res) => {
  res.redirect('/api/status');
});

// Status page
app.get('/api/status', async (req, res) => {
  const dataDir = STORAGE_DIR;
  let lastCheck = "Never";
  let inmateCount = 0;
  let changeCount = 0;
  let viewCount = 0;

  try {
    const hashFile = path.join(dataDir, "prev_hash.txt");
    if (fs.existsSync(hashFile)) {
      const stats = fs.statSync(hashFile);
      lastCheck = stats.mtime.toISOString();
    }

    const rosterFile = path.join(dataDir, "prev_roster.txt");
    if (fs.existsSync(rosterFile)) {
      const content = fs.readFileSync(rosterFile, "utf-8");
      const bookingMatches = content.match(/Booking #:/g);
      inmateCount = bookingMatches ? bookingMatches.length : 0;
    }

    changeCount = getAllEventLines().length;

    const metricsFile = path.join(dataDir, "metrics.json");
    let metrics = { statusViews: 0, historyViews: 0, emailViews: 0 };

    if (fs.existsSync(metricsFile)) {
      try {
        metrics = JSON.parse(fs.readFileSync(metricsFile, "utf-8"));
      } catch (e) {}
    }
    metrics.statusViews = (metrics.statusViews || 0) + 1;
    viewCount = metrics.statusViews;

    try {
      fs.writeFileSync(metricsFile, JSON.stringify(metrics));
    } catch (e) {
      console.error("Failed to write metrics:", e);
    }
  } catch (e) {}

  const siblingTotals = await getSiblingTotals();
  const masonCount = inmateCount;
  inmateCount += siblingTotals.inCustody;
  changeCount += siblingTotals.changes;

  // Per-monitor counts for the hub list: Mason's own, plus each sibling's
  // (a sibling monitor's data lives at `<its hub url>data`, as
  // test/hub-totals.test.js enforces).
  const countsByUrl = {};
  for (const m of HUB_MONITORS) {
    if (m.roster) continue;
    if (m.internal) countsByUrl[m.url] = masonCount;
    else if (m.url in HUB_TOTALS_EXCLUDED) countsByUrl[m.url] = 'no in-custody count';
    else if (`${m.url}data` in siblingTotals.byBase) countsByUrl[m.url] = siblingTotals.byBase[`${m.url}data`];
  }
  // The in-custody row says how many jails its total covers. Derived, so it
  // stays true as monitors are added or go down.
  // A monitor can cover several jails (King lists its sources), so count
  // jails, not monitors.
  const jailsPerUrl = url => SIBLING_MONITORS.find(s => s.base === `${url}data`)?.sources?.length || 1;
  const countedJails = Object.entries(countsByUrl)
    .filter(([, n]) => typeof n === 'number')
    .reduce((sum, [url]) => sum + jailsPerUrl(url), 0);
  // Every jail facility we monitor, whether or not its count came back.
  const totalJails = HUB_MONITORS.filter(m => !m.roster && !(m.url in HUB_TOTALS_EXCLUDED))
    .reduce((sum, m) => sum + (m.internal ? 1 : jailsPerUrl(m.url)), 0);
  const docTotal = await getDocTotal();
  const fmt = n => n.toLocaleString('en-US');
  const checked = lastCheck !== "Never" ? new Date(lastCheck) : null;
  const pst = { timeZone: 'America/Los_Angeles' };
  const todayLine = new Date().toLocaleDateString('en-US', { ...pst, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const checkLine = checked
    ? `Last check ${checked.toLocaleTimeString('en-US', { ...pst, hour: 'numeric', minute: '2-digit' })} · updates automatically`
    : 'Not checked yet';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
${gaHead()}
  <title>Washington Jail Data</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <script>
    // Apply a saved theme before the page paints, so it never flashes light.
    try { var t = localStorage.getItem('hub-theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch (e) {}
  </script>
  <meta name="description" content="Live jail data from ${totalJails} jail facilities in Washington State: ${inmateCount.toLocaleString('en-US')} people in custody right now.">
  <style>
    ${HUB_THEME_VARS}
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow-x: hidden; width: 100%; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.5; background: var(--paper); color: var(--text); }
    a { color: var(--ink); }
    a:hover { color: var(--gold); }
    .wrapper { max-width: 1120px; margin: 0 auto; padding: 0 20px 56px; }
    .serif { font-family: 'Times New Roman', Times, serif; letter-spacing: -0.4px; }
    .dateline { padding-top: 18px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
    .live { display: inline-flex; align-items: center; gap: 8px; }
    .live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--live); }
    .masthead { margin-top: 10px; border-top: 1px solid var(--ink); border-bottom: 4px double var(--ink); padding: 12px 0 10px; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 24px; }
    .masthead .title { font-weight: 700; font-size: 50px; line-height: 1.1; color: var(--ink); text-decoration: none; }
    .masthead nav { display: flex; flex-wrap: wrap; gap: 2px 4px; margin-left: -10px; }
    .masthead nav a { padding: 10px; font-size: 14px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; text-decoration: none; }
    .lede { padding: 40px 0 28px; border-bottom: 1px solid var(--rule-strong); }
    .lede h1 { max-width: 860px; font-weight: 400; font-size: 28px; line-height: 1.25; letter-spacing: -0.6px; color: var(--ink); }
    .ledger-card { margin-top: 28px; max-width: 720px; background: var(--ledger-bg); border: 1px solid var(--ledger-edge); border-radius: 10px; }
    :root[data-theme="dark"] .ledger-card { padding: 6px 20px; }
    @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .ledger-card { padding: 6px 20px; } }
    .ledger { width: 100%; border-collapse: collapse; border-top: 2px solid var(--ledger-top); }
    .ledger th, .ledger td { padding: 14px 4px; border-bottom: 1px solid var(--rule); vertical-align: baseline; }
    .ledger tr:last-child th, .ledger tr:last-child td { border-bottom-color: var(--ledger-last); }
    .ledger th { text-align: left; font-size: 17px; font-weight: 400; color: var(--ink); }
    .ledger th span { display: block; font-size: 14px; font-weight: 400; color: var(--muted); }
    .ledger td { text-align: right; font-size: 34px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ledger td.gold { color: var(--gold); }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .map-section { padding: 28px 0; border-bottom: 1px solid var(--rule-strong); }
    .counties-section, .rosters-section { padding-top: 32px; }
    .rosters-section > * + * { margin-top: 10px; }
    .footer { margin-top: 32px; border-top: 4px double var(--ink); padding-top: 16px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--muted); }
    .contact-btn { min-height: 44px; display: inline-flex; align-items: center; padding: 0 18px; background: var(--ink); border-radius: 4px; font-size: 14px; font-weight: 700; color: var(--paper); text-decoration: none; }
    .contact-btn:hover { color: var(--paper); background: var(--button-hover); }
    .theme-toggle { width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 1px solid var(--rule-strong); border-radius: 50%; color: var(--ink); cursor: pointer; margin-left: 6px; }
    .theme-toggle:hover { border-color: var(--ink); }
    .theme-toggle:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
    .theme-toggle .sun { display: none; }
    :root[data-theme="dark"] .theme-toggle .sun { display: block; }
    :root[data-theme="dark"] .theme-toggle .moon { display: none; }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) .theme-toggle .sun { display: block; }
      :root:not([data-theme="light"]) .theme-toggle .moon { display: none; }
    }
    .masthead nav { align-items: center; }
    @media (max-width: 600px) {
      .masthead .title { font-size: 38px; }
      .lede { padding-top: 28px; }
      .lede h1 { font-size: 22px; }
      .ledger th { font-size: 16px; }
      .ledger td { font-size: 28px; }
    }
${HUB_MAP_CSS}
  </style>
</head>
<body>
  <div class="wrapper">
    <header>
      <div class="dateline">
        <span>${todayLine}</span>
        <span class="live"><span class="live-dot" aria-hidden="true"></span>${checkLine}</span>
      </div>
      <div class="masthead">
        <a class="title serif" href="/api/status">Washington Jail Data</a>
        <nav aria-label="Main">
          <a href="#counties">Counties</a>
          <a href="/contact">Contact</a>
          <button type="button" class="theme-toggle" id="theme-toggle" aria-label="Switch to dark mode">
            <svg class="moon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
            <svg class="sun" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
          </button>
        </nav>
      </div>
    </header>
    <main>
      <section class="lede" aria-labelledby="lede-title">
        <h1 id="lede-title" class="serif">Live jail data from ${totalJails} jail facilities in Washington State.</h1>
        <div class="ledger-card"><table class="ledger">
          <caption class="sr-only">Washington Jail Data at a glance</caption>
          <tbody>
            <tr>
              <th scope="row">In custody right now${countedJails < totalJails ? `<span>${countedJails} of ${totalJails} jails reporting</span>` : ''}</th>
              <td class="serif gold">${fmt(inmateCount)}</td>
            </tr>
            <tr>
              <th scope="row">Bookings and releases logged</th>
              <td class="serif">${fmt(changeCount)}</td>
            </tr>${typeof docTotal === 'number' ? `
            <tr>
              <th scope="row">In Washington Department of Corrections custody</th>
              <td class="serif">${fmt(docTotal)}</td>
            </tr>` : ''}
          </tbody>
        </table></div>
      </section>
      ${renderHubMap(countsByUrl)}
    </main>
    <script>
      (function () {
        var btn = document.getElementById('theme-toggle');
        var root = document.documentElement;
        var mq = window.matchMedia('(prefers-color-scheme: dark)');
        function isDark() { return root.dataset.theme ? root.dataset.theme === 'dark' : mq.matches; }
        function sync() {
          var dark = isDark();
          btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
          btn.setAttribute('aria-pressed', String(dark));
        }
        btn.addEventListener('click', function () {
          var next = isDark() ? 'light' : 'dark';
          root.dataset.theme = next;
          try { localStorage.setItem('hub-theme', next); } catch (e) {}
          sync();
        });
        mq.addEventListener('change', sync);
        sync();
      })();
    </script>
    <footer class="footer">
      <span>Built from public jail rosters, checked automatically. ${viewCount.toLocaleString('en-US')} page views.</span>
      <a class="contact-btn" href="/contact">Contact</a>
    </footer>
  </div>
</body>
</html>`;

  res.send(html);
});

// Full current roster with names/charges - gated like /api/admin/* since
// nothing in this codebase depends on it being public (verified: no
// sibling-monitor fetch, no internal call, not linked from any page).
app.get('/api/roster.csv', requireAdminKey, async (req, res) => {
try {
  res.setHeader('X-Robots-Tag', 'noindex, noarchive');
  const response = await fetch(PDF_URL);
  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  await archiveRawPdf(buffer, PDF_URL, response);
  const result = await PDFParser(buffer);
  const bookings = extractBookings(result.text);

  const rows = [['Name', 'Booking Date', 'Release Date', 'Charges']];
  for (const b of bookings.values()) {
    rows.push([
      b.name,
      b.bookDate,
      b.releaseDate,
      b.charges.join(' | ')
    ]);
  }

  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="mason-county-roster.csv"');
  res.send(csv);
} catch (error) {
  res.status(500).json({ error: error.message });
}
});

// Run check
app.get('/api/run', async (req, res) => {
  try {
    ensureStorageDir();

    // Fetch main roster
    const response = await fetch(PDF_URL);
    if (!response.ok) {
      throw new Error("Failed to download PDF: " + response.status);
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    await archiveRawPdf(buffer, PDF_URL, response);

    const pdfPath = path.join(STORAGE_DIR, "current.pdf");
    fs.writeFileSync(pdfPath, buffer);

    const result = await PDFParser(buffer);
    const text = result.text;

    // Court + offense class for everyone currently on the roster. Side
    // channel only — must never break the scrape it's attached to.
    try {
      recordBookingCharges(extractBookings(text), 'live');
    } catch (e) {
      console.error('booking_charges record error (non-fatal):', e.message);
    }

    const textPath = path.join(STORAGE_DIR, "current_text.txt");
    fs.writeFileSync(textPath, text);
    
    // Also save a sample block for debugging
    const sampleBlock = text.substring(0, 2000);
    const debugPath = path.join(STORAGE_DIR, "debug_sample.txt");
    fs.writeFileSync(debugPath, sampleBlock);

    // Fetch release stats
    const releaseStats = await fetchReleaseStats();

    const currentHash = crypto.createHash("md5").update(text).digest("hex");
    const timestamp = new Date().toISOString();

    const hashFile = path.join(STORAGE_DIR, "prev_hash.txt");
    const rosterFile = path.join(STORAGE_DIR, "prev_roster.txt");
    const logFile = path.join(STORAGE_DIR, "change_log.txt");
    const pendingReleasesFile = path.join(STORAGE_DIR, "pending_releases.json");

    let previousHash;
    let previousText;
    let hasChanged = false;
    let isFirstRun = false;
    let addedLines = [];
    let removedLines = [];
    
    // Load pending releases
    let pendingReleases = [];
    if (fs.existsSync(pendingReleasesFile)) {
      try {
        pendingReleases = JSON.parse(fs.readFileSync(pendingReleasesFile, "utf-8"));
      } catch (e) {
        pendingReleases = [];
      }
    }

    if (fs.existsSync(hashFile) && fs.existsSync(rosterFile)) {
      previousHash = fs.readFileSync(hashFile, "utf-8").trim();
      previousText = fs.readFileSync(rosterFile, "utf-8");
      hasChanged = currentHash !== previousHash;

      if (hasChanged) {
        const currentBookings = extractBookings(text);
        const previousBookings = extractBookings(previousText);

        for (const [id, booking] of currentBookings) {
          if (!previousBookings.has(id)) {
            addedLines.push(formatBooked(booking));
          }
        }
        
        // Track releases
        const newPendingReleases = [];
        for (const [id, booking] of previousBookings) {
          if (!currentBookings.has(id)) {
            const releaseResult = formatReleased(booking, releaseStats, true);
            removedLines.push(releaseResult.text);
            
            // If release details are pending, track it
            if (releaseResult.hasPendingDetails) {
              newPendingReleases.push({
                name: booking.name,
                bookingData: booking,
                detectedAt: timestamp
              });
            }
          }
        }
        
        // Update pending releases list
        pendingReleases = [...pendingReleases, ...newPendingReleases];
        
        addedLines = addedLines.slice(0, 30);
        removedLines = removedLines.slice(0, 30);
      }
    } else {
      isFirstRun = true;
    }
    
    // Check for updates to pending releases
    let updatedReleases = [];
    let stillPending = [];
    
    for (const pending of pendingReleases) {
      const releaseInfo = releaseStats.get(pending.name);
      if (releaseInfo) {
        // Found updated info!
        updatedReleases.push({
          name: pending.name,
          details: releaseInfo,
          charges: pending.bookingData.charges,
          bookDate: pending.bookingData.bookDate
        });
      } else {
        // Still waiting for details
        stillPending.push(pending);
      }
    }
    
    // Save updated pending list
    fs.writeFileSync(pendingReleasesFile, JSON.stringify(stillPending, null, 2));

    fs.writeFileSync(hashFile, currentHash);
    fs.writeFileSync(rosterFile, text);

      // Build log entry for roster changes
    let logEntry = "";
    
    if (isFirstRun) {
      // On first run, log all current inmates as booked
      const currentBookings = extractBookings(text);
      const allInmates = Array.from(currentBookings.values()).map(b => formatBooked(b));
      
      // Sort by booking date (newest first)
      allInmates.sort((a, b) => {
        const dateA = extractDateFromLine(a);
        const dateB = extractDateFromLine(b);
        return dateB - dateA; // Newest first
      });
      
      logEntry = allInmates.map(l => "BOOKED | " + l).join("\n") + "\n\n";
      
    } else if (hasChanged) {
      // For changes, add new bookings and releases in chronological order
      const changes = [];
      
      // Add new bookings
      addedLines.forEach(line => {
        changes.push({
          type: "BOOKED",
          line: line,
          date: extractDateFromLine(line)
        });
      });
      
      // Add releases (convert format)
      removedLines.forEach(line => {
        // Convert "Name | Booked: Date | Charges" to "Name | Released: Date | Charges"
        const releaseLine = line.replace("Booked:", "Released:");
        changes.push({
          type: "RELEASED",
          line: releaseLine,
          date: extractDateFromLine(line) || new Date() // Use booking date or current date
        });
      });
      
      // Sort changes by date (newest first)
      changes.sort((a, b) => b.date - a.date);
      
      // Format changes
      logEntry = changes.map(c => `${c.type} | ${c.line}`).join("\n") + "\n\n";
      
    } else {
      logEntry = ""; // No changes, don't add anything
    }

    fs.appendFileSync(logFile, logEntry);

    // Dual-write: also insert into SQLite, parsing the exact same text that
    // was just appended to change_log.txt so both stores can never drift.
    for (const line of logEntry.split('\n')) {
      if (line.trim()) insertEventsFromLine(line);
    }

    // Add separate entry for updated release details if any
    if (updatedReleases.length > 0) {
      const updateEntry =
        "\n================================================================================\n" +
        "Release details update at: " + timestamp +
        "\n================================================================================\n" +
        "UPDATED RELEASE INFORMATION (" + updatedReleases.length + "):\n" +
        updatedReleases.map(r => {
          const bailAmount = parseFloat(r.details.bail.replace(/[$,]/g, ''));
          const bailText = bailAmount > 0 ? " | Bail Posted: " + r.details.bail : "";
          const computed = (r.bookDate && r.bookDate !== 'Unknown')
            ? computeTimeServed(r.bookDate, r.details.releaseDateTime)
            : null;
          const timeServedStr = computed || r.details.timeServed;

          return "  ✓ " + r.name + " | Released: " + r.details.releaseDateTime +
            " | Time served: " + timeServedStr +
            bailText +
            " (" + r.details.releaseType + ")" +
            " | Charges: " + (r.charges.join(", ") || "None listed");
        }).join("\n") + "\n";
      
      fs.appendFileSync(logFile, updateEntry);
    }

    const message = isFirstRun
      ? "Initial roster captured successfully!"
      : hasChanged
        ? "Changes detected! " + addedLines.length + " new bookings, " + removedLines.length + " releases." +
          (updatedReleases.length > 0 ? " Also updated " + updatedReleases.length + " release details." : "")
        : updatedReleases.length > 0
          ? "Updated release details for " + updatedReleases.length + " inmates."
          : "No changes detected.";

    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="3;url=/api/history"><style>body{font-family:sans-serif;background:#092530;color:#C9BD8A;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;}.container{text-align:center;padding:2rem;}.success{color:#6B7A2A;font-size:3rem;margin-bottom:1rem;}h1{color:#F2EBD3;margin-bottom:1rem;}p{color:#FFFFFF;}</style></head><body><div class="container"><div class="success">✓</div><h1>Workflow Complete</h1><p>' +
      message +
      "</p><p>Redirecting to Change Log...</p></div></body></html>";

    res.send(html);
  } catch (error) {
    console.error('Error in /api/run:', error);
    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:sans-serif;background:#092530;color:#C9BD8A;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;}.container{text-align:center;padding:2rem;}.error{color:#ef4444;font-size:3rem;margin-bottom:1rem;}h1{color:#ef4444;margin-bottom:1rem;}p{color:#FFFFFF;}a{color:#C9BD8A;}</style></head><body><div class="container"><div class="error">✗</div><h1>Error</h1><p>' +
      (error.message || "Unknown error") +
      '</p><p><a href="/api/status">Back to Status</a></p></div></body></html>';
    res.send(html);
  }
});

// History page - UPDATED for new log format
app.get('/api/history', (req, res) => {
  let entries = [];

  try {
    const lines = getAllEventLines({ windowDays: HISTORY_WINDOW_DAYS, maxCustodyDays: MAX_PLAUSIBLE_CUSTODY_DAYS });

    // Group by date
    const entriesByDate = {};

    for (const line of lines) {
      if (line.startsWith('BOOKED |') || line.startsWith('RELEASED |')) {
        // Extract date from line, normalized to "YYYY-MM-DD" regardless of
        // whether the line is in ISO or legacy "MM/DD/YY" format.
        const dateMatch = line.match(/(?:Booked|Released):\s+(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/);
        if (dateMatch) {
          const dateKey = dateMatch[1].includes('/') ? toIsoDateTime(dateMatch[1]) : dateMatch[1];

          if (!entriesByDate[dateKey]) {
            entriesByDate[dateKey] = { date: dateKey, booked: [], released: [] };
          }

          if (line.startsWith('BOOKED |')) {
            entriesByDate[dateKey].booked.push(line.replace('BOOKED | ', ''));
          } else {
            entriesByDate[dateKey].released.push(line.replace('RELEASED | ', ''));
          }
        }
      }
    }

    // Convert to array and sort by date (newest first)
    entries = Object.values(entriesByDate).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (e) {
    console.error('History parse error:', e);
  }

  // "5d0h0m" -> "5 days 57 minutes" (zero-value units omitted, matching
  // how the site operator wants the held duration read at a glance).
  function formatHeldDuration(timeServedStr) {
    const m = timeServedStr.match(/(\d+)d(\d+)h(\d+)m/);
    if (!m) return '';
    const d = parseInt(m[1], 10), h = parseInt(m[2], 10), mins = parseInt(m[3], 10);
    const parts = [];
    if (d > 0) parts.push(`${d} day${d !== 1 ? 's' : ''}`);
    if (h > 0) parts.push(`${h} hour${h !== 1 ? 's' : ''}`);
    if (mins > 0 || parts.length === 0) parts.push(`${mins} minute${mins !== 1 ? 's' : ''}`);
    return parts.join(' ');
  }

  function buildInmateRow(line, type = 'booked') {
    const namePart = line.split(' | ')[0] || 'Unknown';
    // Reconstruct "MM/DD/YY HH:MM:SS" for display regardless of whether the
    // line is stored in ISO or legacy format. Requires a time component, so
    // date-only entries (time genuinely unknown) fall through to blank, same
    // as before the ISO migration.
    const timeMatch = line.match(/(?:Booked|Released):\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}:\d{2})/);
    const time = timeMatch ? formatShortDateTime(parseBookingDate(timeMatch[1])) : '';
    const chargesMatch = line.match(/Charges:\s+(.+)$/);
    const charges = chargesMatch ? chargesMatch[1].trim() : '';
    const timeServedMatch = line.match(/Time served:\s+([^|(]+)/);
    const timeServed = timeServedMatch ? timeServedMatch[1].trim() : '';
    const bailMatch = line.match(/Bail Posted:\s+(\$[\d,]+\.\d{2})/);
    const bail = bailMatch ? bailMatch[1].trim() : '';
    const releaseParenMatch = line.match(/\(([^)]+)\)/);
    const releaseRaw = releaseParenMatch ? releaseParenMatch[1].trim() : '';
    const releaseLabel = releaseRaw ? (RELEASE_TYPE_NAMES[releaseRaw] || releaseRaw) : '';
    const warrant = /WARRANT/i.test(charges);
    const badgeClass = type === 'released' ? 'badge-released' : 'badge-booked';
    const badgeText = type === 'released' ? 'RELEASED' : 'BOOKED';
    const rowClass = type === 'released' ? 'row-released' : 'row-booked';
    const heldText = type === 'released' && timeServed ? formatHeldDuration(timeServed) : '';
    let detailRows = '';
    if (charges) detailRows += '<div class="detail-row"><span class="detail-label">Charges</span><span class="detail-value">' + charges + '</span></div>';
    if (timeServed) detailRows += '<div class="detail-row"><span class="detail-label">Served</span><span class="detail-value">' + timeServed + '</span></div>';
    if (bail) detailRows += '<div class="detail-row"><span class="detail-label">Bail</span><span class="detail-value">' + bail + '</span></div>';
    if (releaseLabel) detailRows += '<div class="detail-row"><span class="detail-label">Release</span><span class="detail-value">' + releaseLabel + '</span></div>';
    return '<details class="inmate-row ' + rowClass + '">' +
      '<summary>' +
      '<span class="inmate-name">' + namePart + '</span>' +
      (heldText ? '<span class="inmate-held">Held: ' + heldText + '</span>' : '') +
      (time ? '<span class="inmate-time">' + time + '</span>' : '') +
      (warrant ? '<span class="status-badge badge-warrant">WARRANT</span>' : '') +
      '<span class="status-badge ' + badgeClass + '">' + badgeText + '</span>' +
      '<span class="chevron">▾</span>' +
      '</summary>' +
      (detailRows ? '<div class="inmate-details">' + detailRows + '</div>' : '') +
      '</details>';
  }

  const entriesHtml = entries.length > 0 ? entries.map(entry => {
    // entry.date is "YYYY-MM-DD"; reformat to "MM/DD/YYYY" for display.
    const [year, month, day] = entry.date.split('-');
    const displayDate = `${month}/${day}/${year}`;
    const bookedHtml = entry.booked.length > 0 ?
      '<div class="section-label booked">Booked (' + entry.booked.length + ')</div>' +
      entry.booked.map(b => buildInmateRow(b, 'booked')).join('') : '';
    const releasedHtml = entry.released.length > 0 ?
      '<div class="section-label released">Released (' + entry.released.length + ')</div>' +
      entry.released.map(r => buildInmateRow(r, 'released')).join('') : '';
    return '<div class="date-group"><div class="date-label">' + displayDate + '</div>' +
           bookedHtml + releasedHtml + '</div>';
  }).join('') :
  '<p class="no-data">No changes recorded yet. Run the workflow to start monitoring.</p>';

  const html = `<!DOCTYPE html>
<html>
<head>
${gaHead()}
  <title>Booked and Released Log - Washington Jail Data</title>
  <meta name="robots" content="noindex, noarchive">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    ${THEME_VARS}
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow-x: hidden; width: 100%; }
    body { font-family: 'Inter', Arial, sans-serif; font-size: 8pt; background: var(--bg); color: var(--text); min-height: 100vh; }
    .page-header { display: flex; justify-content: space-between; align-items: center; }
    .county-label { font-size: 0.7rem; font-weight: 600; letter-spacing: 2px; text-transform: uppercase; color: var(--accent); }
    .public-records { font-size: 0.7rem; font-weight: 500; letter-spacing: 1px; text-transform: uppercase; color: var(--muted); }
    h1 { font-family: 'Playfair Display', Georgia, serif; font-size: 2.5rem; font-weight: 700; color: var(--head); letter-spacing: -0.5px; margin: 0.75rem 0 1rem; }
    .nav-bar { display: flex; gap: 0.5rem; margin-bottom: 1.25rem; }
    .nav-btn { padding: 0.5rem 1rem; background: var(--card); color: var(--text); border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 8pt; border: 1px solid var(--border); transition: background 0.15s; }
    .nav-btn:hover { background: var(--hover); color: var(--head); }
    .container { max-width: 900px; margin: 0 auto; padding: 1.5rem 2rem 3rem; }
    .date-group { margin-bottom: 2rem; }
    .date-label { font-size: 0.7rem; font-weight: 600; letter-spacing: 2px; text-transform: uppercase; color: var(--accent); padding-bottom: 0.5rem; border-bottom: 1px solid var(--border); margin-bottom: 0.75rem; }
    .section-label { font-size: 0.65rem; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; margin: 0.75rem 0 0.4rem; }
    .section-label.booked { color: var(--accent); }
    .section-label.released { color: var(--released); }
    details.inmate-row { background: var(--card); border-radius: 6px; margin-bottom: 0.35rem; border: 1px solid var(--border); border-left-width: 4px; overflow: hidden; }
    details.inmate-row.row-booked { border-left-color: var(--border); }
    details.inmate-row.row-released { border-left-color: var(--released); }
    details.inmate-row > summary { list-style: none; display: flex; align-items: center; gap: 0.6rem; padding: 0.7rem 1rem; cursor: pointer; user-select: none; }
    details.inmate-row > summary::-webkit-details-marker { display: none; }
    .inmate-name { font-family: 'Fake Receipt', 'Courier New', monospace; font-size: 9.5pt; font-weight: 700; color: var(--head); text-transform: uppercase; letter-spacing: 0.5px; flex: 1; }
    .inmate-time { color: var(--muted); font-size: 7pt; white-space: nowrap; }
    .inmate-held { color: var(--released); font-size: 7pt; font-weight: 600; white-space: nowrap; }
    .status-badge { font-size: 0.58rem; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; padding: 0.18rem 0.45rem; border-radius: 3px; white-space: nowrap; flex-shrink: 0; }
    /* Booked = dark solid, Released = light solid, so the two are
       distinguishable at a glance without reading the text. */
    .badge-booked { background: var(--border); color: var(--head); border: 1px solid var(--hover); }
    .badge-released { background: var(--released); color: var(--bg); border: 1px solid var(--accent); }
    .badge-warrant { background: #5C3A1A; color: var(--head); border: 1px solid #7C4A24; }
    .chevron { color: var(--muted); font-size: 0.65rem; flex-shrink: 0; transition: transform 0.15s; }
    details.inmate-row[open] .chevron { transform: rotate(180deg); }
    .inmate-details { border-top: 1px solid var(--border); padding: 0.5rem 1rem 0.65rem; }
    .detail-row { display: flex; align-items: baseline; gap: 0.75rem; padding: 0.3rem 0; border-bottom: 1px solid var(--border); }
    .detail-row:last-child { border-bottom: none; }
    .detail-label { font-size: 0.6rem; font-weight: 600; letter-spacing: 1px; text-transform: uppercase; color: var(--muted); min-width: 55px; flex-shrink: 0; }
    .detail-value { color: var(--accent); font-size: 7.5pt; line-height: 1.5; }
    .no-data { color: var(--muted); text-align: center; padding: 3rem; }
    .search-input { width: 100%; padding: 0.7rem 1rem; background: var(--card); color: var(--head); border: 1px solid var(--border); border-radius: 6px; font-size: 9pt; font-family: 'Inter', Arial, sans-serif; outline: none; margin-bottom: 1.25rem; }
    .search-input::placeholder { color: var(--muted); }
    .search-input:focus { border-color: var(--accent); }
    a { color: var(--accent); text-decoration: none; }
    @media (max-width: 600px) { .page-header { flex-direction: column; align-items: flex-start; gap: 0.2rem; } h1 { font-size: 1.75rem; } .container { padding: 0 1rem 3rem; } }
    /* On phones the one-line row (name, held, time, badges) is wider than the
       screen and the card's overflow:hidden clips the badge. Stack it instead:
       name + chevron, then "Held: ...", then time with the badges on the right. */
    @media (max-width: 600px) {
      details.inmate-row > summary { flex-wrap: wrap; row-gap: 0.3rem; }
      .inmate-name { order: 0; flex: 1 1 calc(100% - 1.5rem); }
      .chevron { order: 1; }
      .inmate-held { order: 2; flex-basis: 100%; }
      .inmate-time { order: 3; }
      .status-badge { order: 4; }
      .inmate-time + .status-badge, .inmate-held + .status-badge, .inmate-name + .status-badge { margin-left: auto; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="page-header">
      <span class="county-label">Mason County</span>
      <span class="public-records">Public Records — Sheriff's Office</span>
    </div>
    <h1>Jail Roster Monitor</h1>
    <div class="nav-bar">
      <a href="/api/status" class="nav-btn">← Washington Jail Data</a>
      <a href="/api/stats" class="nav-btn">Statistics →</a>
    </div>
    <p class="subtitle">Showing changes from the last ${HISTORY_WINDOW_DAYS} days, plus people currently in custody.</p>
    <input type="text" class="search-input" placeholder="Search by name..." oninput="filterNames(this.value)">
    ${entriesHtml}
  </div>
  <script>
    function filterNames(q) {
      q = q.trim().toLowerCase();
      document.querySelectorAll('details.inmate-row').forEach(el => {
        const name = el.querySelector('.inmate-name').textContent.toLowerCase();
        el.style.display = (!q || name.includes(q)) ? '' : 'none';
      });
      document.querySelectorAll('.date-group').forEach(group => {
        const hasVisible = [...group.querySelectorAll('details.inmate-row')].some(r => r.style.display !== 'none');
        group.style.display = hasVisible ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;

  res.send(html);
});

// Stats Dashboard - UPDATED for new format
app.get('/api/stats', (req, res) => {
  try {
    const lines = getAllEventLines();

    if (lines.length === 0) {
      return res.send(getStatsHTML({
        totalBookings: 0,
        totalReleases: 0,
        currentPopulation: 0,
        avgPopulation: 0,
        recidivismRate: 0,
        distinctPeopleBooked: 0,
        peopleBookedMoreThanOnce: 0,
        commonCharges: [],
        bookingsByDay: {},
        avgStayDays: 0,
        releaseTypes: {},
        timeSeriesData: [],
        totalBailThisMonth: 0,
        avgBailByCharge: [],
        avgTimeServedMins: 0,
        minTimeServedMins: 0,
        maxTimeServedMins: 0,
        longestInmate: null,
        daysOfData: 0,
        dataCollectionStart: null,
      }));
    }

    // Get data collection start date from first entry in log
    let dataCollectionStart = null;
    let daysOfData = 0;
    for (const line of lines) {
      const firstDate = extractLabeledDate(line, 'Booked') || extractLabeledDate(line, 'Released');
      if (firstDate) {
        dataCollectionStart = firstDate;
        daysOfData = Math.floor((new Date() - firstDate) / (1000 * 60 * 60 * 24));
        break;
      }
    }

    // Parse the log file for NEW format
    let totalBookings = 0;
    let totalReleases = 0;
    let allCharges = [];
    let releaseTypes = {};
    let bookingDates = [];
    let releaseDates = [];
    let stayDurations = [];
    let popEvents = []; // {ts: Date, delta: 1|-1} for avg population

    for (const line of lines) {
      const trimmedLine = line.trim();
      
      // Check for BOOKED entries in NEW format: "BOOKED | NAME | Booked: DATE | Charges: ..."
      if (trimmedLine.startsWith('BOOKED |')) {
        totalBookings++;
        
        // Extract date
        const date = extractLabeledDate(trimmedLine, 'Booked');
        if (date) {
          bookingDates.push(date);
          popEvents.push({ ts: date, delta: 1 });
        }
        
        // Extract charges
        const chargesMatch = trimmedLine.match(/Charges:\s+(.+)/);
        if (chargesMatch) {
          const charges = chargesMatch[1].trim();
          if (charges && charges !== 'None listed') {
            const chargeList = [...new Set(charges.split(',').map(c => normalizeCharge(c.trim())).filter(Boolean))];
            allCharges.push(...chargeList);
          }
        }
      }
      
      // Check for RELEASED entries in NEW format: "RELEASED | NAME | Released: DATE | Charges: ..."
      else if (trimmedLine.startsWith('RELEASED |')) {
        totalReleases++;
        
        // Extract release type
        if (trimmedLine.includes('Not Released')) {
          releaseTypes['Not Released'] = (releaseTypes['Not Released'] || 0) + 1;
        } else if (trimmedLine.includes('Released:')) {
          releaseTypes['Released'] = (releaseTypes['Released'] || 0) + 1;
        }
        
        // Extract release date
        const date = extractLabeledDate(trimmedLine, 'Released');
        if (date) {
          releaseDates.push(date);
          popEvents.push({ ts: date, delta: -1 });
        }
        
        // Extract charges from releases too
        const chargesMatch = trimmedLine.match(/Charges:\s+(.+)/);
        if (chargesMatch) {
          const charges = chargesMatch[1].trim();
          if (charges && charges !== 'None listed' && charges !== 'Not Released') {
            const chargeList = [...new Set(charges.split(',').map(c => normalizeCharge(c.trim())).filter(Boolean))];
            allCharges.push(...chargeList);
          }
        }
      }
      
      // OLD format fallback (if you still have some old entries)
      else if (trimmedLine.startsWith('+ ')) {
        totalBookings++;
        // Handle old "+ NAME | Booked: ..." format if needed
      }
      else if (trimmedLine.startsWith('- ')) {
        totalReleases++;
        // Handle old "- NAME | Released: ..." format if needed
      }
    }
    
    // Calculate charge frequencies
    const chargeCounts = {};
    allCharges.forEach(charge => {
      const cleanCharge = charge.trim().replace(/^[\d.]+/, '').trim();
      if (cleanCharge) {
        chargeCounts[cleanCharge] = (chargeCounts[cleanCharge] || 0) + 1;
      }
    });
    
    const commonCharges = Object.entries(chargeCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([charge, count]) => ({ charge, count }));
    
    // Calculate bookings by day of week
    const bookingsByDay = { Sun: 0, Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 0 };
    bookingDates.forEach(date => {
      if (date && !isNaN(date.getTime())) {
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const day = dayNames[date.getDay()];
        bookingsByDay[day] = (bookingsByDay[day] || 0) + 1;
      }
    });
    
    // Calculate average stay duration by matching names
const bookingsByName = new Map();
const releasesByName = new Map();

// Parse bookings
for (const line of lines) {
  if (line.startsWith('BOOKED |')) {
    const nameMatch = line.match(/BOOKED \| ([^|]+) \|/);
    const bookDate = extractLabeledDate(line, 'Booked');

    if (nameMatch && bookDate) {
      const name = nameMatch[1].trim();
      if (!bookingsByName.has(name)) {
        bookingsByName.set(name, []);
      }
      bookingsByName.get(name).push(bookDate);
    }
  }

  else if (line.startsWith('RELEASED |')) {
    const nameMatch = line.match(/RELEASED \| ([^|]+) \|/);
    const releaseDate = extractLabeledDate(line, 'Released');

    if (nameMatch && releaseDate) {
      const name = nameMatch[1].trim();
      if (!releasesByName.has(name)) {
        releasesByName.set(name, []);
      }
      releasesByName.get(name).push(releaseDate);
    }
  }
}

// Recidivism rate: share of distinct people booked more than once in the
// tracked history.
let distinctPeopleBooked = bookingsByName.size;
let peopleBookedMoreThanOnce = 0;
for (const bookDates of bookingsByName.values()) {
  if (bookDates.length > 1) peopleBookedMoreThanOnce++;
}
const recidivismRate = distinctPeopleBooked > 0
  ? Math.round((peopleBookedMoreThanOnce / distinctPeopleBooked) * 1000) / 10
  : 0;

// Calculate stays
let totalStayHours = 0;
let stayCount = 0;

for (const [name, bookDates] of bookingsByName.entries()) {
  const relDates = releasesByName.get(name);
  if (relDates) {
    // Match most recent booking to most recent release
    const lastBook = bookDates[bookDates.length - 1];
    const lastRelease = relDates[relDates.length - 1];

    if (lastRelease > lastBook) {
      const stayMs = lastRelease - lastBook;
      const stayHours = stayMs / (1000 * 60 * 60);

      if (stayHours > 0 && stayHours < 8760) { // Between 0 and 365 days
        totalStayHours += stayHours;
        stayCount++;
      }
    }
  }
}

const avgStayDays = stayCount > 0 ? Math.round((totalStayHours / stayCount) / 24) : 0;

    // --- NEW STATS FROM RELEASE HISTORY ---

    // Build name->charges map from BOOKED lines
    const nameToCharges = new Map();
    for (const line of lines) {
      if (line.startsWith('BOOKED |')) {
        const nm = line.match(/BOOKED \| ([^|]+) \|/);
        const ch = line.match(/Charges:\s+(.+)/);
        if (nm && ch) {
          const charges = [...new Set(ch[1].split(',').map(c => normalizeCharge(c.trim())).filter(c => c && c !== 'None listed'))];
          nameToCharges.set(normalizeName(nm[1]), charges);
        }
      }
    }

    // Parse RELEASED lines for release types and bail
    const releaseTypeCounts = {};
    const bailByCharge = {};
    let totalBailThisMonth = 0;
    const nowStats = new Date();

    for (const line of lines) {
      if (line.startsWith('RELEASED |')) {
        // Extract release type code from "(RBB)" pattern
        const typeMatch = line.match(/\(([A-Z]{2,5})\)\s*\|/);
        if (typeMatch) {
          const type = resolveReleaseTypeCode(typeMatch[1]);
          releaseTypeCounts[type] = (releaseTypeCounts[type] || 0) + 1;
        }

        // Extract bail amount
        const bailMatch = line.match(/Bail Posted:\s*\$([\d,]+\.\d{2})/);
        if (bailMatch) {
          const bail = parseFloat(bailMatch[1].replace(/,/g, ''));
          if (bail > 0) {
            // Check if this month
            const releaseDate = extractLabeledDate(line, 'Released');
            if (releaseDate && releaseDate.getFullYear() === nowStats.getFullYear() && releaseDate.getMonth() === nowStats.getMonth()) {
              totalBailThisMonth += bail;
            }
            // Correlate bail with charges
            const nm = line.match(/RELEASED \| ([^|]+) \|/);
            if (nm) {
              const charges = nameToCharges.get(normalizeName(nm[1])) || [];
              charges.forEach(charge => {
                if (!bailByCharge[charge]) bailByCharge[charge] = { total: 0, count: 0 };
                bailByCharge[charge].total += bail;
                bailByCharge[charge].count++;
              });
            }
          }
        }
      }
    }

    // Average bail by charge type (top 5)
    const avgBailByCharge = Object.entries(bailByCharge)
      .map(([charge, data]) => ({ charge, avgBail: Math.round(data.total / data.count), count: data.count }))
      .sort((a, b) => b.avgBail - a.avgBail)
      .slice(0, 5);

    // Precise time served and release types from history
    let historyTimeMinutes = [];
    let finalReleaseTypes = releaseTypeCounts;
    {
      try {
        const history = getAllReleases();
        const historyTypeCounts = {};
        for (const entry of history) {
          const tsMatch = (entry.timeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
          if (tsMatch) {
            const mins = parseInt(tsMatch[1]) * 1440 + parseInt(tsMatch[2]) * 60 + parseInt(tsMatch[3]);
            if (mins > 0 && mins < PLAUSIBLE_TIME_SERVED_CEILING_MINS) historyTimeMinutes.push(mins);
          }
          if (entry.releaseType) {
            const type = resolveReleaseTypeCode(entry.releaseType);
            historyTypeCounts[type] = (historyTypeCounts[type] || 0) + 1;
          }
        }
        if (Object.keys(historyTypeCounts).length > 0) finalReleaseTypes = historyTypeCounts;
      } catch (e) { /* ignore */ }
    }

    // Time served stats (precise, from PDF data)
    let avgTimeServedMins = 0, medianTimeServedMins = 0, minTimeServedMins = 0, maxTimeServedMins = 0;
    if (historyTimeMinutes.length > 0) {
      avgTimeServedMins = Math.round(historyTimeMinutes.reduce((a, b) => a + b, 0) / historyTimeMinutes.length);
      minTimeServedMins = Math.min(...historyTimeMinutes);
      maxTimeServedMins = Math.max(...historyTimeMinutes);
      const sorted = [...historyTimeMinutes].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      medianTimeServedMins = sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
    }

    // Longest current inmate (from roster)
    let longestInmate = null;
    let longestDays = 0;

    // Get current population from roster file
    let currentPopulation = 0;
    const rosterFile = path.join(STORAGE_DIR, 'prev_roster.txt');
    if (fs.existsSync(rosterFile)) {
      const content = fs.readFileSync(rosterFile, 'utf-8');
      const bookingMatches = content.match(/Booking #:/g);
      currentPopulation = bookingMatches ? bookingMatches.length : 0;

      // Also find longest-serving current inmate
      const currentBookings = extractBookings(content);
      for (const [, booking] of currentBookings.entries()) {
        if (booking.bookDate && booking.bookDate !== 'Unknown') {
          const bookDate = parseBookingDate(booking.bookDate);
          if (bookDate) {
            const daysIn = (nowStats - bookDate) / (1000 * 60 * 60 * 24);
            if (daysIn > longestDays) {
              longestDays = daysIn;
              longestInmate = { name: booking.name, days: Math.floor(daysIn), bookDate: booking.bookDate };
            }
          }
        }
      }
    }
    
    // Average daily population from event timeline
    let avgPopulation = 0;
    if (popEvents.length > 0) {
      popEvents.sort((a, b) => a.ts - b.ts);
      // Estimate starting population: current minus net change logged
      const netChange = totalBookings - totalReleases;
      let pop = Math.max(0, currentPopulation - netChange);
      const dailyPops = {};
      for (const ev of popEvents) {
        pop = Math.max(0, pop + ev.delta);
        dailyPops[ev.ts.toDateString()] = pop;
      }
      const pops = Object.values(dailyPops);
      if (pops.length > 0) {
        avgPopulation = Math.round(pops.reduce((a, b) => a + b, 0) / pops.length);
      }
    }

    // Prepare time series data (last 30 days)
    const last30Days = [];
    const today = new Date();
    
    for (let i = 29; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(date.getDate() - i);
      const dateStr = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      
      // Count bookings for this day
      const dayBookings = bookingDates.filter(bookingDate => {
        if (!bookingDate || isNaN(bookingDate.getTime())) return false;
        return bookingDate.toDateString() === date.toDateString();
      }).length;
      
      last30Days.push({ date: dateStr, count: dayBookings });
    }
    
    const stats = {
      totalBookings,
      totalReleases,
      currentPopulation,
      avgPopulation,
      recidivismRate,
      distinctPeopleBooked,
      peopleBookedMoreThanOnce,
      commonCharges,
      bookingsByDay,
      avgStayDays,
      releaseTypes: finalReleaseTypes,
      timeSeriesData: last30Days,
      dataCollectionStart: dataCollectionStart ? dataCollectionStart.toLocaleDateString('en-US') : null,
      daysOfData,
      totalBailThisMonth,
      avgBailByCharge,
      avgTimeServedMins,
      medianTimeServedMins,
      minTimeServedMins,
      maxTimeServedMins,
      longestInmate,
      longestCurrentMins: longestInmate ? Math.round(longestDays * 24 * 60) : 0,
    };
    
    res.send(getStatsHTML(stats));
    
  } catch (error) {
    console.error('Stats error:', error);
    res.send('Error generating stats: ' + error.message);
  }
});


function polarToCartesian(cx, cy, r, angleDeg) {
  const angleRad = (angleDeg - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(angleRad), y: cy + r * Math.sin(angleRad) };
}

// Renders a simple SVG pie chart + legend for a list of {label, value} slices.
function renderPieChart(slices, size = 220) {
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  if (total <= 0) return '';
  const r = size / 2;
  const cx = r, cy = r;

  let paths;
  if (slices.length === 1) {
    paths = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${slices[0].color}" />`;
  } else {
    let angle = 0;
    paths = slices.map(s => {
      const sweep = (s.value / total) * 360;
      const startAngle = angle;
      const endAngle = angle + sweep;
      angle = endAngle;
      const start = polarToCartesian(cx, cy, r, endAngle);
      const end = polarToCartesian(cx, cy, r, startAngle);
      const largeArcFlag = sweep > 180 ? 1 : 0;
      return `<path d="M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z" fill="${s.color}"><title>${s.label}: ${s.value} (${((s.value / total) * 100).toFixed(1)}%)</title></path>`;
    }).join('');
  }

  const legend = slices.map(s => `
    <div style="display:flex; align-items:center; gap:0.5rem; font-size:0.8rem; color:var(--text);">
      <span style="display:inline-block; width:12px; height:12px; border-radius:3px; background:${s.color}; flex-shrink:0;"></span>
      <span>${s.label} — ${((s.value / total) * 100).toFixed(1)}%</span>
    </div>
  `).join('');

  return `
    <div style="display:flex; flex-wrap:wrap; gap:2rem; align-items:center; margin-top:1.5rem;">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${paths}</svg>
      <div style="display:flex; flex-direction:column; gap:0.5rem;">${legend}</div>
    </div>
  `;
}

function getStatsHTML(stats) {
  const maxCharge = Math.max(...stats.commonCharges.map(c => c.count), 1);
  const maxDay = Math.max(...Object.values(stats.bookingsByDay), 1);

  return `<!DOCTYPE html>
<html>
<head>
${gaHead()}
  <title>Statistics Dashboard - Washington Jail Data</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,600;0,700;1,400&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    ${THEME_VARS}
    @font-face { font-family: 'Fake Receipt'; src: url('/fonts/FakeReceipt.otf') format('opentype'); font-weight: normal; font-style: normal; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', Arial, sans-serif;
      font-size: 9pt;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 2rem;
    }
    .container { max-width: 1200px; margin: 0 auto; }
    h1 {
      font-family: 'Playfair Display', Georgia, serif;
      font-size: 2.5rem;
      margin-bottom: 0.5rem;
      color: var(--head);
      font-weight: 700;
      letter-spacing: -0.5px;
    }
    .subtitle { color: var(--muted); margin-bottom: 2rem; }
    .back-link {
      display: inline-block;
      margin-bottom: 1.5rem;
      color: var(--accent);
      text-decoration: none;
    }
    .back-link:hover { text-decoration: underline; }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 1rem;
      margin-bottom: 2rem;
    }
    .stat-card {
      background: var(--card);
      border-radius: 12px;
      padding: 1.5rem;
      border-left: 4px solid var(--hover);
    }
    .stat-card.purple { border-left-color: var(--accent); }
    .stat-card.blue { border-left-color: var(--hover); }
    .stat-card.orange { border-left-color: var(--text); }

    .stat-value {
      font-size: 2.5rem;
      font-weight: bold;
      color: var(--text);
      margin-bottom: 0.25rem;
      font-family: 'Playfair Display', Georgia, serif;
    }
    .stat-label {
      color: var(--muted);
      font-size: 0.875rem;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .chart-container {
      background: var(--card);
      border-radius: 12px;
      padding: 1.5rem;
      margin-bottom: 1rem;
    }
    .chart-title {
      font-family: 'Playfair Display', Georgia, serif;
      color: var(--head);
      font-size: 1.2rem;
      font-weight: 600;
      margin-bottom: 1rem;
    }

    .bar-chart { margin-top: 1rem; }
    .bar-item {
      display: flex;
      align-items: center;
      margin-bottom: 0.75rem;
    }
    .bar-label {
      min-width: 200px;
      color: var(--text);
      font-size: 0.8rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bar-fill {
      background: linear-gradient(90deg, var(--hover), var(--accent));
      height: 24px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      padding: 0 0.5rem;
      color: var(--head);
      font-weight: bold;
      font-size: 0.75rem;
      min-width: 30px;
    }

    .day-chart {
      display: flex;
      gap: 0.5rem;
      align-items: flex-end;
      height: 200px;
      margin-top: 1rem;
    }
    .day-bar {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
    }
    .day-bar-fill {
      width: 100%;
      background: linear-gradient(180deg, var(--hover), var(--accent));
      border-radius: 4px 4px 0 0;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      color: var(--head);
      font-size: 0.7rem;
      font-weight: bold;
      padding-bottom: 0.25rem;
    }
    .day-label {
      color: var(--muted);
      font-size: 0.75rem;
      margin-top: 0.5rem;
    }

    .release-types {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 1rem;
      margin-top: 1rem;
    }
    .release-type {
      background: var(--card-deep);
      padding: 1rem;
      border-radius: 8px;
      text-align: center;
    }
    .release-type-count {
      font-size: 1.5rem;
      font-weight: bold;
      color: var(--text);
      font-family: 'Playfair Display', Georgia, serif;
    }
    .release-type-label {
      color: var(--muted);
      font-size: 0.75rem;
      margin-top: 0.25rem;
    }

    .time-series {
      display: flex;
      gap: 2px;
      align-items: flex-end;
      height: 150px;
      margin-top: 1rem;
    }
    .time-bar {
      flex: 1;
      background: linear-gradient(180deg, var(--hover), var(--accent));
      border-radius: 2px 2px 0 0;
      position: relative;
      min-width: 8px;
    }
    .time-bar:hover {
      background: linear-gradient(180deg, var(--accent), var(--text));
    }
  </style>
</head>
<body>
  <div class="container">
    <a href="/api/status" class="back-link">← Back to Status</a>
    <h1>Statistics Dashboard</h1>
    <p class="subtitle">Data from the Mason County Jail Roster${stats.dataCollectionStart ? ` since ${stats.dataCollectionStart}` : ''}</p>

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-value">${stats.totalBookings.toLocaleString()}</div>
        <div class="stat-label">Total Bookings Tracked</div>
      </div>
      <div class="stat-card purple">
        <div class="stat-value">${stats.totalReleases.toLocaleString()}</div>
        <div class="stat-label">Total Releases Tracked</div>
      </div>
      <div class="stat-card blue">
        <div class="stat-value">${stats.currentPopulation}</div>
        <div class="stat-label">Current Population</div>
      </div>
      <div class="stat-card blue">
        <div class="stat-value">${stats.avgPopulation}</div>
        <div class="stat-label">Avg Daily Population</div>
      </div>
      <div class="stat-card purple">
        <div class="stat-value">${stats.recidivismRate}%</div>
        <div class="stat-label">Recidivism Rate (${stats.peopleBookedMoreThanOnce.toLocaleString()} of ${stats.distinctPeopleBooked.toLocaleString()} people booked more than once)</div>
      </div>
    </div>

    <div class="chart-container">
      <div class="chart-title">Bookings Over Last 30 Days</div>
      <div class="time-series">
        ${stats.timeSeriesData.map(d => {
          const maxCount = Math.max(...stats.timeSeriesData.map(x => x.count), 1);
          const height = (d.count / maxCount) * 100;
          return `<div class="time-bar" style="height: ${height}%" title="${d.date}: ${d.count} booking${d.count !== 1 ? 's' : ''}"></div>`;
        }).join('')}
      </div>
    </div>
    
    <div class="chart-container">
      <div class="chart-title">Most Common Charges</div>
      <div class="bar-chart">
        ${stats.commonCharges.map(item => `
          <div class="bar-item">
            <div class="bar-label">${item.charge}</div>
            <div class="bar-fill" style="width: ${(item.count / maxCharge) * 300}px;">
              ${item.count}
            </div>
          </div>
        `).join('')}
        ${stats.commonCharges.length === 0 ? '<p style="color: var(--muted);">No charge data available yet</p>' : ''}
      </div>
    </div>
    
    <div class="chart-container">
      <div class="chart-title">Bookings by Day of Week</div>
      <div class="day-chart">
        ${Object.entries(stats.bookingsByDay).map(([day, count]) => `
          <div class="day-bar">
            <div class="day-bar-fill" style="height: ${(count / maxDay) * 180}px;">
              ${count > 0 ? count : ''}
            </div>
            <div class="day-label">${day}</div>
          </div>
        `).join('')}
      </div>
    </div>

    ${(() => {
      const releaseTypeEntries = Object.entries(stats.releaseTypes)
        .filter(([code]) => Object.prototype.hasOwnProperty.call(RELEASE_TYPE_NAMES, code))
        .sort((a, b) => b[1] - a[1]);
      if (releaseTypeEntries.length === 0) return '';
      const pieSlices = releaseTypeEntries.map(([code, count], i) => ({
        label: `${code} — ${RELEASE_TYPE_NAMES[code] || code}`,
        value: count,
        color: PIE_CHART_COLORS[i % PIE_CHART_COLORS.length]
      }));
      return `
<div class="chart-container">
  <div class="chart-title">Release Type Breakdown</div>
  <div class="release-types">
    ${releaseTypeEntries.map(([code, count]) => `
      <div class="release-type">
        <div class="release-type-count">${count}</div>
        <div style="font-size: 1rem; font-weight: bold; color: var(--released); margin: 0.25rem 0;">${code}</div>
        <div class="release-type-label">${RELEASE_TYPE_NAMES[code] || code}</div>
      </div>
    `).join('')}
  </div>
  ${renderPieChart(pieSlices)}
</div>`;
    })()}

    ${stats.avgTimeServedMins > 0 ? `
    <div class="chart-container">
      <div class="chart-title">Time Served Statistics (from PDF Data)</div>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 1rem; margin-top: 1rem;">
        <div style="background: var(--card-deep); padding: 1rem; border-radius: 8px; text-align: center;">
          <div style="font-size: 1.5rem; font-weight: bold; color: var(--text); font-family: 'Playfair Display', Georgia, serif;">${formatMinutes(stats.avgTimeServedMins)}</div>
          <div style="color: var(--muted); font-size: 0.75rem; margin-top: 0.25rem;">Mean Time Served</div>
        </div>
        <div style="background: var(--card-deep); padding: 1rem; border-radius: 8px; text-align: center;">
          <div style="font-size: 1.5rem; font-weight: bold; color: var(--text); font-family: 'Playfair Display', Georgia, serif;">${formatMinutes(stats.medianTimeServedMins)}</div>
          <div style="color: var(--muted); font-size: 0.75rem; margin-top: 0.25rem;">Median Time Served</div>
        </div>
        <div style="background: var(--card-deep); padding: 1rem; border-radius: 8px; text-align: center;">
          <div style="font-size: 1.5rem; font-weight: bold; color: var(--text); font-family: 'Playfair Display', Georgia, serif;">${formatMinutes(stats.minTimeServedMins)}</div>
          <div style="color: var(--muted); font-size: 0.75rem; margin-top: 0.25rem;">Shortest Stay</div>
        </div>
        <div style="background: var(--card-deep); padding: 1rem; border-radius: 8px; text-align: center;">
          <div style="font-size: 1.5rem; font-weight: bold; color: var(--text); font-family: 'Playfair Display', Georgia, serif;">${stats.longestCurrentMins > 0 ? formatMinutes(stats.longestCurrentMins) : 'N/A'}</div>
          <div style="color: var(--muted); font-size: 0.75rem; margin-top: 0.25rem;">Longest Current Stay</div>
        </div>
      </div>
    </div>` : ''}

    ${ /* TODO: re-enable Average Bail by Charge Type in a few weeks (data still being collected via avgBailByCharge)
    stats.avgBailByCharge.length > 0 ? `
    <div class="chart-container">
      <div class="chart-title">Average Bail by Charge Type</div>
      <div class="bar-chart">
        ${(() => {
          const maxBail = Math.max(...stats.avgBailByCharge.map(x => x.avgBail), 1);
          return stats.avgBailByCharge.map(item => `
            <div class="bar-item">
              <div class="bar-label">${item.charge}</div>
              <div class="bar-fill" style="width: ${(item.avgBail / maxBail) * 300}px; background: linear-gradient(90deg, var(--muted), var(--released));">
                $${item.avgBail.toLocaleString()}
              </div>
            </div>
          `).join('');
        })()}
      </div>
    </div>` : ''
    */ ''}

  </div>
</body>
</html>`;
}

// ── DEEP STATS (unlisted admin page) ─────────────────────────────────────────
app.get('/api/deepstats', async (req, res) => {
  try {
    // Load history
    const history = getAllReleases();

    const parseChargeList = text => [...new Set((text || '').split(',').map(c => normalizeCharge(c.trim())).filter(c => c && c !== 'None listed'))];

    // Charges per release come from the booking that release ended (the
    // most recent booking at or before it), not from the person's first-ever
    // booking — otherwise every later release of a repeat arrestee is
    // credited with their old charges. Keyed by (name, release time), the
    // releases table's own unique key.
    const releasesWithBooking = getReleasesWithBookingDate();
    const releaseKey = e => `${e.name}|${e.releaseDateTime}`;
    const chargesByRelease = new Map(releasesWithBooking.map(r => [releaseKey(r), parseChargeList(r.bookingCharges)]));
    const releaseCharges = e => chargesByRelease.get(releaseKey(e)) || [];

    // Build name→charges (first booking per person, used for person-level
    // stats) and booked-names list from change log
    const nameToCharges = new Map();
    const bookedNamesList = [];
    const bookDatesByName = new Map();
    for (const line of getAllEventLines()) {
      if (line.startsWith('BOOKED |')) {
        const nm = line.match(/BOOKED \| ([^|]+) \|/);
        const ch = line.match(/Charges:\s+(.+)/);
        if (nm) {
          const name = nm[1].trim();
          bookedNamesList.push(name);
          // Keyed by normalizeName so release names (all caps, sometimes a
          // trailing space) find the charges booked under the same person.
          if (ch && !nameToCharges.has(normalizeName(name))) {
            const charges = parseChargeList(ch[1]);
            if (charges.length) nameToCharges.set(normalizeName(name), charges);
          }
          const bookDate = extractLabeledDate(line, 'Booked');
          if (bookDate) {
            if (!bookDatesByName.has(name)) bookDatesByName.set(name, []);
            bookDatesByName.get(name).push(bookDate);
          }
        }
      }
    }

    const now = new Date();
    const todayStr = now.toDateString();
    const weekAgo  = new Date(now); weekAgo.setDate(weekAgo.getDate() - 7);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const yearStart  = new Date(now.getFullYear(), 0, 1);

    // ── Release type stats ────────────────────────────────────────────────────
    // timeCount is a separate tally from count: count is every release of this
    // type (used for the Count/% columns) and must stay unconditional; timeCount
    // is only the releases that actually contributed to totalMins, so avgTime
    // divides by the right denominator instead of silently underestimating.
    const rtStats = {}; // code → { count, timeCount, totalMins, totalBail, bailCount }
    for (const e of history) {
      const code = normalizeReleaseType(e.releaseType);
      if (!rtStats[code]) rtStats[code] = { count: 0, timeCount: 0, totalMins: 0, totalBail: 0, bailCount: 0 };
      rtStats[code].count++;
      const ts = (e.timeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
      if (ts) {
        const m = parseInt(ts[1])*1440 + parseInt(ts[2])*60 + parseInt(ts[3]);
        if (m > 0 && m < PLAUSIBLE_TIME_SERVED_CEILING_MINS) {
          rtStats[code].totalMins += m;
          rtStats[code].timeCount++;
        }
      }
      const bail = parseFloat((e.bail || '$0').replace(/[$,]/g, ''));
      if (bail > 0) { rtStats[code].totalBail += bail; rtStats[code].bailCount++; }
    }

    // ── Bail stats ────────────────────────────────────────────────────────────
    let bailToday=0, bailWeek=0, bailMonth=0, bailYTD=0;
    let maxBail=0, maxBailEntry=null;
    const bailLeaderboardRaw = [];
    let bailCount=0, noBailCount=0;

    for (const e of history) {
      const bail = parseFloat((e.bail || '$0').replace(/[$,]/g, ''));
      const normalizedType = normalizeReleaseType(e.releaseType);
      const rd = e.releaseDateTime ? parseBookingDate(e.releaseDateTime) : null;
      if (bail > 0) {
        if (rd) {
          if (rd.toDateString() === todayStr) bailToday += bail;
          if (rd >= weekAgo)    bailWeek  += bail;
          if (rd >= monthStart) bailMonth += bail;
          if (rd >= yearStart)  bailYTD   += bail;
        }
        if (bail > maxBail) { maxBail = bail; maxBailEntry = e; }
        bailLeaderboardRaw.push({ ...e, bailAmt: bail, charges: releaseCharges(e) });
      }
      if (normalizedType === 'BAIL') bailCount++;
      else if (normalizedType === 'PR') noBailCount++;
    }
    bailLeaderboardRaw.sort((a, b) => b.bailAmt - a.bailAmt);
    const top10Bail = bailLeaderboardRaw.slice(0, 10);

    // ── Long holds on low bail ──────────────────────────────────────────────
    // Exact time in custody (booking to release, to the minute) compared
    // against bail amount, to surface people held a long time on a
    // comparatively small financial bail — cases where the hold looks driven
    // by inability to pay rather than by the underlying charge.
    const LOW_BAIL_THRESHOLD = 1000;
    const longHoldsLowBail = bailLeaderboardRaw
      .filter(e => e.bailAmt > 0 && e.bailAmt <= LOW_BAIL_THRESHOLD)
      .map(e => {
        const ts = (e.timeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
        const mins = ts ? parseInt(ts[1]) * 1440 + parseInt(ts[2]) * 60 + parseInt(ts[3]) : 0;
        return { ...e, heldMins: mins };
      })
      .filter(e => e.heldMins > 0 && e.heldMins < PLAUSIBLE_TIME_SERVED_CEILING_MINS)
      .sort((a, b) => b.heldMins - a.heldMins)
      .slice(0, 15);
    
    // ── Per-charge correlations ───────────────────────────────────────────────
    const timeByCharge = {}, rtByCharge = {};
    for (const e of history) {
      const charges = releaseCharges(e);
      const ts = (e.timeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
      const mins = ts ? parseInt(ts[1])*1440 + parseInt(ts[2])*60 + parseInt(ts[3]) : 0;
      const type = e.releaseType ? resolveReleaseTypeCode(e.releaseType) : 'UNK';
      for (const charge of charges) {
        if (!charge) continue;
        if (mins > 0 && mins < PLAUSIBLE_TIME_SERVED_CEILING_MINS) {
          if (!timeByCharge[charge]) timeByCharge[charge] = { totalMins:0, count:0, allMins:[] };
          timeByCharge[charge].totalMins += mins;
          timeByCharge[charge].count++;
          timeByCharge[charge].allMins.push(mins);
        }
        if (!rtByCharge[charge]) rtByCharge[charge] = {};
        rtByCharge[charge][type] = (rtByCharge[charge][type] || 0) + 1;
      }
    }

    // Bail is reported as a single total per release, not itemized per
    // charge, so it can only be attributed to a charge when the release has
    // exactly one - a multi-charge release's bail can't be split between
    // its charges without guessing which one it applies to.
    const bailByCharge = {};
    for (const e of history) {
      const charges = releaseCharges(e);
      if (charges.length !== 1) continue;
      const charge = charges[0];
      if (!charge) continue;
      if (!bailByCharge[charge]) bailByCharge[charge] = { total: 0, postedCount: 0, max: 0, totalCount: 0 };
      bailByCharge[charge].totalCount++;
      const bail = parseFloat((e.bail || '$0').replace(/[$,]/g, ''));
      if (bail > 0) {
        bailByCharge[charge].total += bail;
        bailByCharge[charge].postedCount++;
        if (bail > bailByCharge[charge].max) bailByCharge[charge].max = bail;
      }
    }

    // ── Time served ───────────────────────────────────────────────────────────
    let under24=0, over24=0, histMaxMins=0, histMaxEntry=null;
    let histMinMins=Infinity, histMinEntry=null;
    const allServedMins = [];
    for (const e of history) {
      const ts = (e.timeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
      if (ts) {
        const m = parseInt(ts[1])*1440 + parseInt(ts[2])*60 + parseInt(ts[3]);
        if (m > 0 && m < PLAUSIBLE_TIME_SERVED_CEILING_MINS) {
          allServedMins.push(m);
          if (m < 1440) under24++; else over24++;
          if (m > histMaxMins) { histMaxMins = m; histMaxEntry = e; }
          if (m < histMinMins) { histMinMins = m; histMinEntry = e; }
        }
      }
    }
    const histMeanMins = allServedMins.length > 0 ? Math.round(allServedMins.reduce((a,b)=>a+b,0)/allServedMins.length) : 0;
    const _sorted = [...allServedMins].sort((a,b)=>a-b);
    const _mid = Math.floor(_sorted.length/2);
    const histMedianMins = _sorted.length === 0 ? 0 : _sorted.length % 2 === 0 ? Math.round((_sorted[_mid-1]+_sorted[_mid])/2) : _sorted[_mid];

    // ── Frequent flyers ───────────────────────────────────────────────────────
    const nameCounts = {};
    bookedNamesList.forEach(n => { nameCounts[n] = (nameCounts[n] || 0) + 1; });
    const frequentFlyers = Object.entries(nameCounts)
      .filter(([, c]) => c > 1)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([name, count]) => ({ name, count, charges: nameToCharges.get(normalizeName(name)) || [] }));

    // ── Recidivism ────────────────────────────────────────────────────────────
    const totalArrestsTracked = bookedNamesList.length;
    const distinctPeopleBooked = Object.keys(nameCounts).length;
    const peopleBookedMoreThanOnce = Object.values(nameCounts).filter(c => c > 1).length;
    const recidivismRate = distinctPeopleBooked > 0
      ? Math.round((peopleBookedMoreThanOnce / distinctPeopleBooked) * 1000) / 10
      : 0;

    // Gap between consecutive arrests, in days, pooled across every repeat
    // offender (one person with N bookings contributes N-1 gaps).
    const daysBetweenArrests = [];
    for (const dates of bookDatesByName.values()) {
      if (dates.length < 2) continue;
      const sorted = [...dates].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        const days = (sorted[i] - sorted[i - 1]) / 86400000;
        if (days > 0) daysBetweenArrests.push(days);
      }
    }
    const meanDaysBetweenArrests = daysBetweenArrests.length > 0
      ? Math.round((daysBetweenArrests.reduce((a, b) => a + b, 0) / daysBetweenArrests.length) * 10) / 10
      : 0;
    const sortedGaps = [...daysBetweenArrests].sort((a, b) => a - b);
    const gapsMid = Math.floor(sortedGaps.length / 2);
    const medianDaysBetweenArrests = sortedGaps.length === 0 ? 0
      : sortedGaps.length % 2 === 0
        ? Math.round(((sortedGaps[gapsMid - 1] + sortedGaps[gapsMid]) / 2) * 10) / 10
        : Math.round(sortedGaps[gapsMid] * 10) / 10;

    // ── Charge type breakdown ───────────────────────────────────────────────
    // What share of arrestees had at least one charge of a given broad type
    // (violent, property, drug, etc.) — a person with charges in more than
    // one category counts toward each, so this deliberately does not sum to
    // 100%; it answers "what % of people were arrested on a drug charge",
    // not "what % of charges were drug charges".
    const peopleByChargeType = {};
    for (const charges of nameToCharges.values()) {
      const categories = new Set(charges.map(categorizeChargeType));
      for (const cat of categories) {
        peopleByChargeType[cat] = (peopleByChargeType[cat] || 0) + 1;
      }
    }
    const chargeTypeBreakdown = Object.entries(peopleByChargeType)
      .map(([category, count]) => ({
        category,
        count,
        pct: distinctPeopleBooked > 0 ? Math.round((count / distinctPeopleBooked) * 1000) / 10 : 0
      }))
      .sort((a, b) => b.count - a.count);

    // ── Busiest release day/time (from history PDF) ───────────────────────────
    const relDays  = { Sun:0, Mon:0, Tue:0, Wed:0, Thu:0, Fri:0, Sat:0 };
    const relHours = Array(24).fill(0);
    for (const e of history) {
      const dt = e.releaseDateTime ? parseBookingDate(e.releaseDateTime) : null;
      if (dt) {
        relDays[['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dt.getDay()]]++;
        const hr = dt.getHours();
        if (hr >= 0 && hr < 24) relHours[hr]++;
      }
    }

    // ── Busiest book day/time + current longest (live roster PDF) ─────────────
    const bookDays  = { Sun:0, Mon:0, Tue:0, Wed:0, Thu:0, Fri:0, Sat:0 };
    const bookHours = Array(24).fill(0);
    let currentLongest = null, currentLongestDays = 0;
    try {
      const pdfResp = await fetch(PDF_URL);
      if (pdfResp.ok) {
        const buf = Buffer.from(await pdfResp.arrayBuffer());
        await archiveRawPdf(buf, PDF_URL, pdfResp);
        const parsed = await PDFParser(buf);
        for (const [, b] of extractBookings(parsed.text).entries()) {
          if (b.bookDate && b.bookDate !== 'Unknown') {
            const dt = parseBookingDate(b.bookDate);
            if (dt) {
              bookDays[['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dt.getDay()]]++;
              const hr = dt.getHours();
              if (hr >= 0 && hr < 24) bookHours[hr]++;
              const daysIn = (now - dt) / 86400000;
              if (daysIn > currentLongestDays) {
                currentLongestDays = daysIn;
                currentLongest = { name: b.name, days: Math.floor(daysIn), bookDate: b.bookDate, charges: b.charges };
              }
            }
          }
        }
      }
    } catch (e) { console.error('deepstats PDF error:', e); }

    // ── Mason published Credit Served vs. our observed time in custody ────────
    // Mason's releases.time_served is their own "current stint" figure, which
    // understates long stays (see the ceiling-fix PR). This surfaces releases
    // where that figure and our own booking-to-release span disagree by more
    // than a week, computed fresh here (not read from events.time_served,
    // which itself sometimes just falls back to Mason's raw value).
    const DISCREPANCY_THRESHOLD_MINS = 10080; // 7 days
    const timeDiscrepancies = [];
    for (const row of releasesWithBooking) {
      if (!row.bookingDate) continue; // no matching booking found; can't compare
      const masonMatch = (row.masonTimeServed || '').match(/(\d+)d(\d+)h(\d+)m/);
      if (!masonMatch) continue;
      const masonMins = parseInt(masonMatch[1]) * 1440 + parseInt(masonMatch[2]) * 60 + parseInt(masonMatch[3]);
      const computedStr = computeTimeServed(row.bookingDate, row.releaseDateTime);
      if (!computedStr) continue;
      const computedMatch = computedStr.match(/(\d+)d(\d+)h(\d+)m/);
      const computedMins = parseInt(computedMatch[1]) * 1440 + parseInt(computedMatch[2]) * 60 + parseInt(computedMatch[3]);
      const diffMins = Math.abs(computedMins - masonMins);
      if (diffMins > DISCREPANCY_THRESHOLD_MINS) {
        timeDiscrepancies.push({
          name: row.name,
          bookingDate: row.bookingDate,
          releaseDate: row.releaseDateTime,
          computedDays: (computedMins / 1440).toFixed(1),
          masonTimeServed: row.masonTimeServed,
          masonMins,
          releaseType: row.releaseType ? (RELEASE_TYPE_NAMES[resolveReleaseTypeCode(row.releaseType)] || row.releaseType) : '—',
          diffMins,
        });
      }
    }
    timeDiscrepancies.sort((a, b) => b.diffMins - a.diffMins);

    // ── Time to post bail, by bail amount ─────────────────────────────────────
    // Only releases where bail was actually posted. Uses our own booking-to-
    // release span when a matching booking exists, since Mason's published
    // figure understates long stays (see the table above); falls back to
    // Mason's figure otherwise so releases booked before tracking began
    // still count.
    const TIME_TO_POST_BUCKETS = [
      { label: '$1 – $500',        min: 0,     max: 500 },
      { label: '$501 – $1,000',    min: 500,   max: 1000 },
      { label: '$1,001 – $2,500',  min: 1000,  max: 2500 },
      { label: '$2,501 – $5,000',  min: 2500,  max: 5000 },
      { label: '$5,001 – $10,000', min: 5000,  max: 10000 },
      { label: 'Over $10,000',     min: 10000, max: Infinity },
    ];
    const toMins = str => {
      const m = (str || '').match(/(\d+)d(\d+)h(\d+)m/);
      return m ? parseInt(m[1]) * 1440 + parseInt(m[2]) * 60 + parseInt(m[3]) : 0;
    };
    const bailPostedRows = [];
    let timeToPostFromBooking = 0;
    for (const row of releasesWithBooking) {
      const bailAmt = parseFloat((row.bail || '$0').replace(/[$,]/g, ''));
      if (!(bailAmt > 0)) continue;
      const computedMins = row.bookingDate ? toMins(computeTimeServed(row.bookingDate, row.releaseDateTime)) : 0;
      const heldMins = computedMins > 0 ? computedMins : toMins(row.masonTimeServed);
      if (heldMins <= 0 || heldMins >= PLAUSIBLE_TIME_SERVED_CEILING_MINS) continue;
      if (computedMins > 0) timeToPostFromBooking++;
      bailPostedRows.push({ bailAmt, heldMins });
    }
    const timeToPostByBail = summarizeTimeToPostByBail(bailPostedRows, TIME_TO_POST_BUCKETS);

    // ── Time held by most serious charge × how they got out ──────────────────
    // Only releases whose booking has charge class codes (booking_charges),
    // which reach back only as far as archived/Wayback roster PDFs do. Same
    // time-held rule as above (our booking-to-release span, else Mason's).
    const HOLD_OUTCOMES = ['Released without paying', 'Posted bail', 'Time served / disposition', 'Other'];
    const outcomeOf = row => {
      const bail = parseFloat((row.bail || '$0').replace(/[$,]/g, ''));
      const type = normalizeReleaseType(row.releaseType);
      if (bail > 0 || type === 'BAIL') return 'Posted bail';
      if (type === 'PR') return 'Released without paying';
      if (type === 'RCC' || type === 'RCD') return 'Time served / disposition';
      return 'Other';
    };
    const codesByBooking = new Map();
    for (const c of getBookingChargeCodes()) {
      const k = `${normalizeName(c.name)}|${c.bookDate}`;
      if (!codesByBooking.has(k)) codesByBooking.set(k, []);
      codesByBooking.get(k).push(c.code);
    }
    const holdItems = [];
    for (const row of releasesWithBooking) {
      if (!row.bookingDate) continue;
      const severity = severityFromCodes(codesByBooking.get(`${normalizeName(row.name)}|${row.bookingDate}`));
      if (!severity) continue;
      const computedMins = toMins(computeTimeServed(row.bookingDate, row.releaseDateTime));
      const heldMins = computedMins > 0 ? computedMins : toMins(row.masonTimeServed);
      if (heldMins <= 0 || heldMins >= PLAUSIBLE_TIME_SERVED_CEILING_MINS) continue;
      holdItems.push({ row: severity, col: outcomeOf(row), heldMins });
    }
    const holdsBySeverity = summarizeHoldsByGroup(holdItems, SEVERITY_LABELS, HOLD_OUTCOMES);

    res.send(getDeepStatsHTML({
      history, rtStats, nameToCharges, timeDiscrepancies,
      timeToPostByBail, timeToPostTotal: bailPostedRows.length, timeToPostFromBooking,
      holdsBySeverity, holdOutcomes: HOLD_OUTCOMES, holdsWithClass: holdItems.length, totalReleases: releasesWithBooking.length,
      bailToday, bailWeek, bailMonth, bailYTD, bailCount, noBailCount,
      maxBailEntry, top10Bail, longHoldsLowBail, lowBailThreshold: LOW_BAIL_THRESHOLD,
      bailByCharge, timeByCharge, rtByCharge,
      under24, over24,
      histMaxMins, histMaxEntry,
      histMinMins: histMinMins === Infinity ? 0 : histMinMins, histMinEntry,
      histMeanMins, histMedianMins,
      frequentFlyers,
      totalArrestsTracked, distinctPeopleBooked, peopleBookedMoreThanOnce, recidivismRate,
      meanDaysBetweenArrests, medianDaysBetweenArrests,
      chargeTypeBreakdown,
      relDays, relHours, bookDays, bookHours,
      currentLongest,
    }));
  } catch (err) {
    console.error('Deep stats error:', err);
    res.status(500).send('Error: ' + err.message + '\n\nStack: ' + err.stack);
  }
});

function getDeepStatsHTML(d) {
  const total = d.history.length;
  const $ = n => '$' + (n||0).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2});
  const pct = (n, of) => of > 0 ? ((n/of)*100).toFixed(1) + '%' : '—';

  // Precompute sorted arrays
  const rtArr = Object.entries(d.rtStats)
    .sort((a,b) => b[1].count - a[1].count)
    .map(([code, s]) => ({
      code,
      name: RELEASE_TYPE_NAMES[code] || code,
      count: s.count,
      pct: pct(s.count, total),
      pctNum: total > 0 ? (s.count / total) * 100 : 0,
      avgTime: s.totalMins > 0 ? formatMinutes(Math.round(s.totalMins / s.timeCount)) : '—',
      avgTimeMins: s.totalMins > 0 ? Math.round(s.totalMins / s.timeCount) : 0,
      avgBail: s.bailCount > 0 ? $(Math.round(s.totalBail / s.bailCount)) : '—',
      avgBailRaw: s.bailCount > 0 ? Math.round(s.totalBail / s.bailCount) : 0,
    }));

  // Bail can only be attributed to a charge for single-charge releases (bail
  // is one total per release, not itemized per charge), so postedCount/
  // totalCount are both scoped to that same single-charge population -
  // totalCount is not "every release with this charge," it's "every
  // single-charge release with this charge," matching the population avg/max
  // are drawn from.
  const bailByChargeArr = Object.entries(d.bailByCharge)
    .map(([charge, s]) => ({
      charge,
      avg: s.postedCount > 0 ? Math.round(s.total / s.postedCount) : 0,
      max: s.max,
      postedCount: s.postedCount,
      totalCount: s.totalCount,
    }))
    .sort((a,b) => b.max - a.max).slice(0, 12);

  const timeByChargeArr = Object.entries(d.timeByCharge)
    .map(([charge, s]) => {
      const sorted = [...s.allMins].sort((a,b) => a-b);
      const mid = Math.floor(sorted.length/2);
      const medianMins = sorted.length % 2 === 0 ? Math.round((sorted[mid-1]+sorted[mid])/2) : sorted[mid];
      return { charge, avgMins: Math.round(s.totalMins/s.count), medianMins, count: s.count };
    })
    .sort((a,b) => b.count - a.count);

  const rtByChargeArr = Object.entries(d.rtByCharge)
    .map(([charge, types]) => {
      const tot = Object.values(types).reduce((a,b)=>a+b,0);
      const top = Object.entries(types).sort((a,b)=>b[1]-a[1]);
      return { charge, total: tot, top };
    })
    .sort((a,b) => b.total - a.total).slice(0, 10);

  const maxRelDay = Math.max(...Object.values(d.relDays), 1);
  const maxRelHour = Math.max(...d.relHours, 1);
  const maxBookDay = Math.max(...Object.values(d.bookDays), 1);
  const maxBookHour = Math.max(...d.bookHours, 1);

  function dayBar(days, max) {
    return Object.entries(days).map(([day, count]) => `
      <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:4px;">
        <span style="min-width:32px;color:var(--text);font-size:0.75rem;">${day}</span>
        <div style="background:linear-gradient(90deg,var(--hover),var(--accent));height:18px;width:${Math.round((count/max)*260)}px;border-radius:3px;min-width:2px;"></div>
        <span style="color:var(--text);font-size:0.75rem;">${count}</span>
      </div>`).join('');
  }

  function hourBar(hours, max) {
    return hours.map((count, hr) => `
      <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:2px;">
        <span style="min-width:40px;color:var(--accent);font-size:0.7rem;">${String(hr).padStart(2,'0')}:00</span>
        <div style="background:linear-gradient(90deg,var(--card-deep),var(--hover));height:14px;width:${Math.round((count/max)*260)}px;border-radius:2px;min-width:2px;"></div>
        <span style="color:var(--accent);font-size:0.7rem;">${count}</span>
      </div>`).join('');
  }

  return `<!DOCTYPE html>
<html>
<head>
${gaHead()}
  <title>Deep Stats — Washington Jail Data</title>
  <meta name="robots" content="noindex, noarchive">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,600;0,700;1,400&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    ${THEME_VARS}
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Inter',Arial,sans-serif;font-size:8.5pt;background:var(--bg);color:var(--text);padding:2rem;min-height:100vh}
    .wrap{max-width:1100px;margin:0 auto}
    h1{font-family:'Playfair Display',Georgia,serif;font-size:1.6rem;color:var(--head);margin-bottom:0.25rem;font-weight:700}
    h2{font-family:'Playfair Display',Georgia,serif;font-size:0.95rem;color:var(--accent);font-weight:600;margin:2rem 0 0.75rem;border-bottom:1px solid var(--border);padding-bottom:0.4rem}
    a{color:var(--accent);text-decoration:none}
    .subtitle{color:var(--muted);font-size:0.75rem;margin-bottom:2rem}
    table{width:100%;border-collapse:collapse;font-size:0.8rem;margin-top:0.5rem}
    th{color:var(--muted);text-align:left;padding:0.4rem 0.5rem;border-bottom:1px solid var(--border);font-weight:normal;text-transform:uppercase;font-size:0.7rem;letter-spacing:0.5px}
    td{padding:0.35rem 0.5rem;border-bottom:1px solid var(--card-deep);color:var(--text);vertical-align:top}
    tr:hover td{background:var(--card)}
    .val{color:var(--head);font-weight:bold;font-family:'Fake Receipt','Courier New',monospace}
    .dim{color:var(--muted)}
    .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0.75rem;margin-top:0.75rem}
    .card{background:var(--card);border-radius:8px;padding:1rem;border-left:3px solid var(--hover)}
    .card .v{font-size:1.6rem;font-weight:bold;color:var(--text);font-family:'Playfair Display',Georgia,serif}
    .card .l{color:var(--muted);font-size:0.7rem;text-transform:uppercase;letter-spacing:0.5px;margin-top:0.15rem}
    .two-col{display:grid;grid-template-columns:1fr 1fr;gap:1.5rem}
    @media(max-width:700px){.two-col{grid-template-columns:1fr}}
    .chip{display:inline-block;background:var(--card-deep);border:1px solid var(--border);padding:1px 6px;border-radius:3px;font-size:0.7rem;margin:1px;color:var(--text)}
    .charge-type-list{display:flex;flex-direction:column;gap:0.5rem;margin-top:0.5rem}
    .charge-type-row{display:grid;grid-template-columns:220px 1fr 100px;align-items:center;gap:0.75rem}
    @media(max-width:700px){.charge-type-row{grid-template-columns:130px 1fr 80px;font-size:0.75rem}}
    .charge-type-label{color:var(--text);font-size:0.8rem}
    .charge-type-bar-track{background:var(--card-deep);border-radius:4px;height:14px;overflow:hidden}
    .charge-type-bar-fill{background:linear-gradient(90deg,var(--hover),var(--accent));height:100%;border-radius:4px}
    .charge-type-pct{color:var(--head);font-weight:bold;font-size:0.8rem;text-align:right}
    th.sortable{cursor:pointer;user-select:none}
    th.sortable:hover{color:var(--text)}
    th.sortable::after{content:'';display:inline-block;width:0.6em}
    th.sorted-asc::after{content:'▴';display:inline-block;width:0.6em;color:var(--accent)}
    th.sorted-desc::after{content:'▾';display:inline-block;width:0.6em;color:var(--accent)}
  </style>
</head>
<body>
<div class="wrap">
  <a href="/api/status" style="font-size:0.75rem;color:var(--accent);">← status</a>
  <h1 style="margin-top:0.5rem;">Deep Analytics</h1>
  <p class="subtitle">Mason County Jail · ${total} releases in history · Unlisted</p>

  <h2>Recidivism</h2>
  <div class="cards">
    <div class="card" style="border-left-color:var(--accent)">
      <div class="v">${d.recidivismRate}%</div>
      <div class="l">Recidivism Rate</div>
    </div>
    <div class="card">
      <div class="v">${d.peopleBookedMoreThanOnce.toLocaleString()} / ${d.distinctPeopleBooked.toLocaleString()}</div>
      <div class="l">People Booked More Than Once (of Distinct People Booked)</div>
    </div>
    <div class="card">
      <div class="v">${d.totalArrestsTracked.toLocaleString()}</div>
      <div class="l">Total Arrests Tracked</div>
    </div>
    <div class="card" style="border-left-color:#0B7C5C">
      <div class="v">${d.meanDaysBetweenArrests > 0 ? d.meanDaysBetweenArrests + 'd' : '—'}</div>
      <div class="l">Mean Time Between Arrests (Repeat Offenders)</div>
    </div>
    <div class="card" style="border-left-color:#0B7C5C">
      <div class="v">${d.medianDaysBetweenArrests > 0 ? d.medianDaysBetweenArrests + 'd' : '—'}</div>
      <div class="l">Median Time Between Arrests (Repeat Offenders)</div>
    </div>
  </div>

  <h2>Charge Type Breakdown</h2>
  <p class="subtitle" style="margin-bottom:0.75rem;">% of distinct arrestees with at least one charge of this type — a person charged with, say, both a drug and a violent offense counts toward both, so this does not sum to 100%.</p>
  <div class="charge-type-list">
    ${d.chargeTypeBreakdown.map(c => `
      <div class="charge-type-row">
        <div class="charge-type-label">${c.category}</div>
        <div class="charge-type-bar-track"><div class="charge-type-bar-fill" style="width:${c.pct}%"></div></div>
        <div class="charge-type-pct">${c.pct}% <span class="dim">(${c.count})</span></div>
      </div>
    `).join('')}
    ${d.chargeTypeBreakdown.length === 0 ? '<p class="dim">No charge data yet</p>' : ''}
  </div>

  <h2>Release Type Breakdown</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="code" data-type="text">Code</th>
      <th class="sortable" data-sort="name" data-type="text">Name</th>
      <th class="sortable sorted-desc" data-sort="count" data-type="num">Count</th>
      <th class="sortable" data-sort="pct" data-type="num">%</th>
      <th class="sortable" data-sort="avgtime" data-type="num">Avg Time Served</th>
      <th class="sortable" data-sort="avgbail" data-type="num">Avg Bail Posted (if any)</th>
    </tr></thead>
    <tbody>
    ${rtArr.map(r => `<tr data-code="${r.code.toLowerCase()}" data-name="${r.name.toLowerCase().replace(/"/g, '&quot;')}" data-count="${r.count}" data-pct="${r.pctNum}" data-avgtime="${r.avgTimeMins}" data-avgbail="${r.avgBailRaw}">
      <td class="val">${r.code}</td>
      <td>${r.name}</td>
      <td>${r.count}</td>
      <td>${r.pct}</td>
      <td>${r.avgTime}</td>
      <td>${r.avgBail}</td>
    </tr>`).join('')}
    ${rtArr.length === 0 ? '<tr><td colspan="6" class="dim">No data yet — run /api/run first</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Bail Posted Summary</h2>
  <p class="subtitle" style="margin-bottom:0.75rem;">Data collected tarting in March 2026</p>
  <div class="cards">
    <div class="card"><div class="v">${$( d.bailToday)}</div><div class="l">Today</div></div>
    <div class="card"><div class="v">${$(d.bailWeek)}</div><div class="l">Last 7 Days</div></div>
    <div class="card"><div class="v">${$(d.bailMonth)}</div><div class="l">This Month</div></div>
    <div class="card"><div class="v">${$(d.bailYTD)}</div><div class="l">Year to Date</div></div>
    <div class="card" style="border-left-color:#0B7C5C"><div class="v">${d.bailCount}</div><div class="l">Bail Posted</div></div>
    <div class="card" style="border-left-color:#7C1A1A"><div class="v">${d.noBailCount}</div><div class="l">Zero-Dollar Releases</div></div>
    <div class="card" style="border-left-color:#2A4A5C">
      <div class="v">${d.bailCount + d.noBailCount > 0 ? pct(d.bailCount, d.bailCount + d.noBailCount) : '—'}</div>
      <div class="l">Bail Bond vs PR Release Ratio</div>
    </div>
    ${d.maxBailEntry ? `<div class="card" style="border-left-color:#5C3A1A">
      <div class="v" style="font-size:1.2rem;">${$(d.maxBailEntry.bailAmt || parseFloat((d.maxBailEntry.bail||'$0').replace(/[$,]/g,'')))}</div>
      <div class="l">Most Expensive Bail Posted Ever</div>
      <div style="margin-top:0.4rem;font-size:0.7rem;color:var(--text);font-family:'Fake Receipt','Courier New',monospace;">${d.maxBailEntry.name}</div>
    </div>` : ''}
  </div>

  <h2>Top 10 Bail Posted Leaderboard</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="rank" data-type="num">#</th>
      <th class="sortable" data-sort="name" data-type="text">Name</th>
      <th class="sortable sorted-desc" data-sort="bail" data-type="num">Bail Posted</th>
      <th class="sortable" data-sort="type" data-type="text">Type</th>
      <th class="sortable" data-sort="released" data-type="text">Released</th>
      <th class="sortable" data-sort="charges" data-type="text">Charges</th>
    </tr></thead>
    <tbody>
    ${d.top10Bail.map((e, i) => `<tr data-rank="${i+1}" data-name="${e.name.toLowerCase().replace(/"/g, '&quot;')}" data-bail="${e.bailAmt}" data-type="${(e.releaseType || '').toLowerCase()}" data-released="${e.releaseDateTime || ''}" data-charges="${e.charges.join(', ').toLowerCase().replace(/"/g, '&quot;')}">
      <td class="dim">${i+1}</td>
      <td class="val">${e.name}</td>
      <td style="color:var(--released);font-weight:bold;">${$(e.bailAmt)}</td>
      <td><span class="chip">${e.releaseType || '?'}</span></td>
      <td class="dim">${e.releaseDateTime ? formatShortDateTime(parseBookingDate(e.releaseDateTime)) || '—' : '—'}</td>
      <td style="font-size:0.7rem;">${e.charges.length ? e.charges.join(', ') : '<span class="dim">—</span>'}</td>
    </tr>`).join('')}
    ${d.top10Bail.length === 0 ? '<tr><td colspan="6" class="dim">No bail data yet</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Time to Post Bail, by Bail Amount</h2>
  <p class="subtitle" style="margin-bottom:0.5rem;">Everyone counted here eventually posted bail, so the charge itself didn't keep them in — the wait is roughly how long it took to come up with the money. If the median climbs as bail goes up, the amount is driving the hold. People who never posted aren't in this data at all (Mason only reports bail when it's posted), so this understates the effect. ${d.timeToPostTotal.toLocaleString()} bail-posted releases; ${d.timeToPostFromBooking.toLocaleString()} timed from our observed booking, the rest from Mason's published credit served.</p>
  <table>
    <thead><tr>
      <th class="sortable sorted-asc" data-sort="rank" data-type="num">Bail Range</th>
      <th class="sortable" data-sort="count" data-type="num">Releases</th>
      <th class="sortable" data-sort="p25" data-type="num">Fastest Quarter Out By</th>
      <th class="sortable" data-sort="median" data-type="num">Median Time to Post</th>
      <th class="sortable" data-sort="p75" data-type="num">Slowest Quarter Still In At</th>
      <th class="sortable" data-sort="within24" data-type="num">Out Within 24h</th>
    </tr></thead>
    <tbody>
    ${d.timeToPostByBail.map((b, i) => `<tr data-rank="${i}" data-count="${b.count}" data-p25="${b.p25Mins}" data-median="${b.medianMins}" data-p75="${b.p75Mins}" data-within24="${b.within24hPct}"${b.count < 10 ? ' title="Fewer than 10 releases - too few to read much into" style="opacity:0.55;"' : ''}>
      <td class="val">${b.label}</td>
      <td class="dim">${b.count.toLocaleString()}</td>
      <td>${formatMinutes(b.p25Mins)}</td>
      <td style="color:var(--released);font-weight:bold;">${formatMinutes(b.medianMins)}</td>
      <td>${formatMinutes(b.p75Mins)}</td>
      <td>${b.count ? b.within24hPct + '%' : '—'}</td>
    </tr>`).join('')}
    </tbody>
  </table>
  <p class="subtitle" style="font-size:0.75rem;margin-top:0.25rem;">Faded rows have fewer than 10 releases — too few to draw conclusions from.</p>

  <h2>Time Held by Most Serious Charge</h2>
  <p class="subtitle" style="margin-bottom:0.5rem;">Median time from booking to release, by the most serious charge class on the booking and how the person got out. Comparing across a row holds the charge roughly constant: a long "Time served / disposition" median next to a short "Released without paying" one is time spent in jail on charges of that same class. "Warrant only" means every charge was a bench warrant (e.g. failure to appear), where there may have been no bail to pay. Charge class comes from roster PDFs only as far back as they were archived, so this covers ${d.holdsWithClass.toLocaleString()} of ${d.totalReleases.toLocaleString()} releases and grows with every booking from here on. Each cell shows the median and, in parentheses, how many releases it's based on; faded cells have fewer than 10.</p>
  <table>
    <thead><tr>
      <th>Most serious charge</th>
      ${d.holdOutcomes.map(o => `<th>${o}</th>`).join('')}
      <th>All</th>
    </tr></thead>
    <tbody>
    ${d.holdsBySeverity.map(r => `<tr${r.total.count === 0 ? ' style="opacity:0.55;"' : ''}>
      <td class="val">${r.row}</td>
      ${[...r.cells, r.total].map(c => c.count === 0
        ? '<td class="dim">—</td>'
        : `<td${c.count < 10 ? ' style="opacity:0.55;" title="Fewer than 10 releases - too few to read much into"' : ''}>${formatMinutes(c.medianMins)} <span class="dim">(${c.count})</span></td>`).join('')}
    </tr>`).join('')}
    </tbody>
  </table>

  <h2>Long Holds on Low Bail</h2>
  <p class="subtitle" style="margin-bottom:0.5rem;">Exact time in custody (booking to release, to the minute) for people whose bail posted was $${d.lowBailThreshold.toLocaleString()} or less — the longest holds here look driven more by inability to pay than by the underlying charge.</p>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="rank" data-type="num">#</th>
      <th class="sortable" data-sort="name" data-type="text">Name</th>
      <th class="sortable" data-sort="bail" data-type="num">Bail Posted</th>
      <th class="sortable sorted-desc" data-sort="held" data-type="num">Time Held</th>
      <th class="sortable" data-sort="charges" data-type="text">Charges</th>
    </tr></thead>
    <tbody>
    ${d.longHoldsLowBail.map((e, i) => `<tr data-rank="${i+1}" data-name="${e.name.toLowerCase().replace(/"/g, '&quot;')}" data-bail="${e.bailAmt}" data-held="${e.heldMins}" data-charges="${e.charges.join(', ').toLowerCase().replace(/"/g, '&quot;')}">
      <td class="dim">${i+1}</td>
      <td class="val">${e.name}</td>
      <td style="color:var(--released);font-weight:bold;">${$(e.bailAmt)}</td>
      <td class="val">${formatMinutes(e.heldMins)}</td>
      <td style="font-size:0.7rem;">${e.charges.length ? e.charges.join(', ') : '<span class="dim">—</span>'}</td>
    </tr>`).join('')}
    ${d.longHoldsLowBail.length === 0 ? '<tr><td colspan="5" class="dim">No qualifying releases yet</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Mason County published Credit Served vs. observed time in custody</h2>
  <p class="subtitle" style="margin-bottom:0.5rem;">These are two different measures — Mason's published value tracks time in the current booking stint, ours is booking date to release date — and the published value appears to understate long stays. Showing releases where they disagree by more than 7 days.</p>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="name" data-type="text">Name</th>
      <th class="sortable" data-sort="booked" data-type="text">Booking Date</th>
      <th class="sortable" data-sort="released" data-type="text">Release Date</th>
      <th class="sortable" data-sort="computed" data-type="num">Our Computed (days)</th>
      <th class="sortable" data-sort="mason" data-type="num">Mason's Published</th>
      <th class="sortable" data-sort="type" data-type="text">Release Type</th>
    </tr></thead>
    <tbody>
    ${d.timeDiscrepancies.map(e => `<tr data-name="${e.name.toLowerCase().replace(/"/g, '&quot;')}" data-booked="${e.bookingDate || ''}" data-released="${e.releaseDate || ''}" data-computed="${e.computedDays}" data-mason="${e.masonMins}" data-type="${(e.releaseType || '').toLowerCase()}">
      <td class="val">${e.name}</td>
      <td class="dim">${formatShortDateTime(parseBookingDate(e.bookingDate)) || '—'}</td>
      <td class="dim">${formatShortDateTime(parseBookingDate(e.releaseDate)) || '—'}</td>
      <td class="val">${e.computedDays}</td>
      <td class="dim">${e.masonTimeServed}</td>
      <td><span class="chip">${e.releaseType}</span></td>
    </tr>`).join('')}
    ${d.timeDiscrepancies.length === 0 ? '<tr><td colspan="6" class="dim">No discrepancies over 7 days found</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Average &amp; Max Bail Posted by Charge Type</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="charge" data-type="text">Charge</th>
      <th class="sortable" data-sort="avg" data-type="num">Avg Bail Posted</th>
      <th class="sortable sorted-desc" data-sort="max" data-type="num">Highest Bail Posted</th>
      <th class="sortable" data-sort="posted" data-type="num">Posted / Total Releases</th>
    </tr></thead>
    <tbody>
    ${bailByChargeArr.map(r => `<tr data-charge="${r.charge.toLowerCase().replace(/"/g, '&quot;')}" data-avg="${r.avg}" data-max="${r.max}" data-posted="${r.postedCount}">
      <td>${r.charge}</td>
      <td class="val">${$(r.avg)}</td>
      <td style="color:var(--released);">${$(r.max)}</td>
      <td class="dim">${r.postedCount} / ${r.totalCount}</td>
    </tr>`).join('')}
    ${bailByChargeArr.length === 0 ? '<tr><td colspan="4" class="dim">No data yet</td></tr>' : ''}
    </tbody>
  </table>
  <p class="subtitle" style="margin-top:0.5rem;">Bail is reported as a single total per release, so only single-charge releases can be attributed to a charge, and only people who posted bail appear in these figures.</p>

  <h2>Time Served by Charge</h2>
  <p class="subtitle" style="margin-bottom:0.5rem;">Click a column to sort — e.g. by Mean to see the longest average holds.</p>
  <table id="time-by-charge-table">
    <thead>
      <tr>
        <th class="sortable" data-sort="charge" data-type="text">Charge</th>
        <th class="sortable" data-sort="mean" data-type="num">Mean <span class="dim" style="font-weight:normal;">(average)</span></th>
        <th class="sortable" data-sort="median" data-type="num">Median</th>
        <th class="sortable sorted-desc" data-sort="count" data-type="num">Count</th>
      </tr>
    </thead>
    <tbody>
    ${timeByChargeArr.map(r => `<tr data-mean="${r.avgMins}" data-median="${r.medianMins}" data-count="${r.count}" data-charge="${r.charge.toLowerCase().replace(/"/g, '&quot;')}">
      <td>${r.charge}</td>
      <td class="val">${formatMinutes(r.avgMins)}</td>
      <td class="val">${formatMinutes(r.medianMins)}</td>
      <td class="dim">${r.count}</td>
    </tr>`).join('')}
    ${timeByChargeArr.length === 0 ? '<tr><td colspan="4" class="dim">No data yet</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Release Type by Charge</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="charge" data-type="text">Charge</th>
      <th class="sortable sorted-desc" data-sort="total" data-type="num">Total</th>
      <th class="sortable" data-sort="top" data-type="text">Top Release Type</th>
      <th class="sortable" data-sort="breakdown" data-type="text">Full Breakdown</th>
    </tr></thead>
    <tbody>
    ${rtByChargeArr.map(r => `<tr data-charge="${r.charge.toLowerCase().replace(/"/g, '&quot;')}" data-total="${r.total}" data-top="${r.top[0][0].toLowerCase()}" data-breakdown="${r.top.map(([code]) => code).join(' ').toLowerCase()}">
      <td>${r.charge}</td>
      <td class="dim">${r.total}</td>
      <td><span class="chip">${r.top[0][0]}</span> <span class="dim">${r.top[0][1]}×</span></td>
      <td style="font-size:0.7rem;">${r.top.map(([code, cnt]) => `<span class="chip">${code} ${cnt}</span>`).join(' ')}</td>
    </tr>`).join('')}
    ${rtByChargeArr.length === 0 ? '<tr><td colspan="4" class="dim">No data yet</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Time Served Statistics</h2>
  <div class="cards">
    ${d.histMeanMins > 0 ? `<div class="card">
      <div class="v" style="font-size:1.2rem;">${formatMinutes(d.histMeanMins)}</div>
      <div class="l">Mean Time Served</div>
    </div>` : ''}
    ${d.histMedianMins > 0 ? `<div class="card">
      <div class="v" style="font-size:1.2rem;">${formatMinutes(d.histMedianMins)}</div>
      <div class="l">Median Time Served</div>
    </div>` : ''}
    <div class="card">
      <div class="v">${d.under24 + d.over24 > 0 ? pct(d.under24, d.under24+d.over24) : '—'}</div>
      <div class="l">Released in &lt;24 Hours</div>
      <div style="margin-top:0.4rem;font-size:0.7rem;color:var(--muted);">${d.under24} under / ${d.over24} over</div>
    </div>
    ${d.histMinEntry ? `<div class="card" style="border-left-color:#0B7C5C">
      <div class="v" style="font-size:1.2rem;">${formatMinutes(d.histMinMins)}</div>
      <div class="l">Shortest Stay Ever</div>
      <div style="margin-top:0.4rem;font-size:0.7rem;color:var(--text);font-family:'Fake Receipt','Courier New',monospace;">${d.histMinEntry.name}</div>
    </div>` : ''}
    ${d.histMaxEntry ? `<div class="card" style="border-left-color:#7C1A1A">
      <div class="v" style="font-size:1.2rem;">${formatMinutes(d.histMaxMins)}</div>
      <div class="l">Historical Longest Stay</div>
      <div style="margin-top:0.4rem;font-size:0.7rem;color:var(--text);font-family:'Fake Receipt','Courier New',monospace;">${d.histMaxEntry.name}</div>
    </div>` : ''}
    ${d.currentLongest ? `<div class="card" style="border-left-color:#5C3A1A">
      <div class="v" style="font-size:1.2rem;">${d.currentLongest.days}d</div>
      <div class="l">Current Longest Stay</div>
      <div style="margin-top:0.4rem;font-size:0.7rem;color:var(--text);font-family:'Fake Receipt','Courier New',monospace;">${d.currentLongest.name}</div>
      <div style="font-size:0.65rem;color:var(--muted);">In since ${formatShortDateTime(parseBookingDate(d.currentLongest.bookDate))}</div>
    </div>` : ''}
  </div>

  <h2>Frequent Flyers (Booked 2+ Times)</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="name" data-type="text">Name</th>
      <th class="sortable sorted-desc" data-sort="bookings" data-type="num">Bookings</th>
      <th class="sortable" data-sort="charges" data-type="text">Charges</th>
    </tr></thead>
    <tbody>
    ${d.frequentFlyers.map(f => `<tr data-name="${f.name.toLowerCase().replace(/"/g, '&quot;')}" data-bookings="${f.count}" data-charges="${f.charges.join(', ').toLowerCase().replace(/"/g, '&quot;')}">
      <td class="val">${f.name}</td>
      <td style="color:var(--released);text-align:center;">${f.count}</td>
      <td style="font-size:0.7rem;">${f.charges.length ? f.charges.join(', ') : '<span class="dim">—</span>'}</td>
    </tr>`).join('')}
    ${d.frequentFlyers.length === 0 ? '<tr><td colspan="3" class="dim">No repeat bookings yet</td></tr>' : ''}
    </tbody>
  </table>

  <h2>Busiest Release Times (from 48hr PDF)</h2>
  <div class="two-col">
    <div>
      <p style="color:var(--muted);font-size:0.7rem;margin-bottom:0.5rem;text-transform:uppercase;">Day of Week</p>
      ${dayBar(d.relDays, maxRelDay)}
    </div>
    <div>
      <p style="color:var(--muted);font-size:0.7rem;margin-bottom:0.5rem;text-transform:uppercase;">Hour of Day</p>
      ${hourBar(d.relHours, maxRelHour)}
    </div>
  </div>

  <h2>Busiest Booking Times (from live roster PDF)</h2>
  <div class="two-col">
    <div>
      <p style="color:var(--muted);font-size:0.7rem;margin-bottom:0.5rem;text-transform:uppercase;">Day of Week</p>
      ${dayBar(d.bookDays, maxBookDay)}
    </div>
    <div>
      <p style="color:var(--muted);font-size:0.7rem;margin-bottom:0.5rem;text-transform:uppercase;">Hour of Day</p>
      ${hourBar(d.bookHours, maxBookHour)}
    </div>
  </div>

  <h2>Release Type Definitions</h2>
  <table>
    <thead><tr>
      <th class="sortable" data-sort="code" data-type="text">Code</th>
      <th class="sortable" data-sort="meaning" data-type="text">Meaning</th>
    </tr></thead>
    <tbody>
    <tr data-code="rbb" data-meaning="released on bail bond"><td class="val">RBB</td><td>Released on Bail Bond — a bail bondsman posted a surety bond on behalf of the inmate</td></tr>
    <tr data-code="rpr" data-meaning="released on personal recognizance"><td class="val">RPR</td><td>Released on Personal Recognizance — released on a signed promise to appear; no money required</td></tr>
    <tr data-code="roa" data-meaning="released on own recognizance"><td class="val">ROA</td><td>Released on Own Recognizance — same as RPR; released without bail on promise to appear</td></tr>
    <tr data-code="rcb" data-meaning="released on cash bail"><td class="val">RCB</td><td>Released on Cash Bail — full bail amount paid in cash directly to the jail or court</td></tr>
    <tr data-code="rcc" data-meaning="released credit for time served"><td class="val">RCC</td><td>Released — Credit for Time Served — sentence satisfied by time already spent in custody</td></tr>
    <tr data-code="rcd" data-meaning="released court disposition"><td class="val">RCD</td><td>Released — Court Disposition — released following a court ruling or final case disposition</td></tr>
    <tr data-code="rct" data-meaning="released by court order"><td class="val">RCT</td><td>Released by Court Order — judge issued a specific order to release the inmate</td></tr>
    <tr data-code="rfta" data-meaning="released fta dismissed"><td class="val">RFTA</td><td>Released — FTA / Dismissed — charges dismissed or failure-to-appear warrant resolved</td></tr>
    <tr data-code="rncm" data-meaning="released no charges filed"><td class="val">RNCM</td><td>Released — No Charges Filed — prosecutor declined to file; inmate released without charges</td></tr>
    <tr data-code="rnhm" data-meaning="released no hold"><td class="val">RNHM</td><td>Released — No Hold — no active hold or detainer; no legal basis to continue detention</td></tr>
    <tr data-code="mis" data-meaning="released mistaken identity"><td class="val">MIS</td><td>Released — Mistaken Identity — wrong person was arrested or booked</td></tr>
    <tr data-code="rtr" data-meaning="released to rehab treatment"><td class="val">RTR</td><td>Released to Rehab/Treatment — transferred to a treatment or rehabilitation program</td></tr>
    </tbody>
  </table>

</div>
<script>
  document.querySelectorAll('table').forEach(table => {
    const headers = table.querySelectorAll('th.sortable');
    if (!headers.length) return;
    const tbody = table.querySelector('tbody') || table;
    headers.forEach(th => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        const type = th.dataset.type || 'text';
        const wasDesc = th.classList.contains('sorted-desc');
        const dir = wasDesc ? 'asc' : 'desc';
        headers.forEach(h => h.classList.remove('sorted-asc', 'sorted-desc'));
        th.classList.add(dir === 'asc' ? 'sorted-asc' : 'sorted-desc');
        const rows = [...tbody.querySelectorAll('tr')].filter(r => r.dataset[key] !== undefined);
        rows.sort((a, b) => {
          let av = a.dataset[key], bv = b.dataset[key];
          if (type === 'num') { av = parseFloat(av) || 0; bv = parseFloat(bv) || 0; }
          if (av < bv) return dir === 'asc' ? -1 : 1;
          if (av > bv) return dir === 'asc' ? 1 : -1;
          return 0;
        });
        rows.forEach(r => tbody.appendChild(r));
      });
    });
  });
</script>
</body>
</html>`;
}

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Visit: http://localhost:${PORT}`);

  // Auto-run roster check every 30 minutes
  const RUN_INTERVAL_MS = 30 * 60 * 1000;
  const autoRun = () => {
    fetch(`http://localhost:${PORT}/api/run`)
      .then(r => r.text())
      .then(t => console.log(`[auto-run] ${new Date().toISOString()} — ${t.slice(0, 120)}`))
      .catch(e => console.error(`[auto-run error] ${new Date().toISOString()} —`, e.message));
  };
  setInterval(autoRun, RUN_INTERVAL_MS);
  console.log(`[auto-run] scheduled every 30 minutes`)
});