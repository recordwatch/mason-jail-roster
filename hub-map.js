// Clickable Washington county map for the hub page (/api/status).
//
// wa-counties.json holds pre-projected SVG paths for all 39 counties,
// generated once from the Census-derived us-atlas package (counties-10m)
// with a Washington-centered conformal conic projection, so the page needs
// no mapping library at runtime.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'wa-counties.json'), 'utf-8'));

// Every monitor the hub links to. `county` must match a county name in
// wa-counties.json; Nisqually is a tribal jail, drawn as a marker instead.
// `internal` links stay in this tab (Mason is served by this app).
// `roster` entries link straight to a county's official roster: we run no
// monitor there. Everything else is a monitor of ours with its own repo.
export const HUB_MONITORS = [
  { county: 'Mason',        label: 'Mason County',        url: '/api/history', internal: true },
  { county: 'Kitsap',       label: 'Kitsap County',       url: 'https://kitsap.wajaildata.org/' },
  { county: 'Pierce',       label: 'Pierce County',       url: 'https://pierce.wajaildata.org/' },
  { county: 'Thurston',     label: 'Thurston County',     url: 'https://thurston.wajaildata.org/' },
  { county: 'Whatcom',      label: 'Whatcom County',      url: 'https://whatcom.wajaildata.org/' },
  { county: 'Grays Harbor', label: 'Grays Harbor County', url: 'https://graysharbor.wajaildata.org/' },
  { county: 'Clallam',      label: 'Clallam County',      url: 'https://clallam.wajaildata.org/' },
  { county: 'King',         label: 'King County',         url: 'https://king.wajaildata.org/' },
  { county: 'Jefferson',    label: 'Jefferson County',    url: 'https://jefferson.wajaildata.org/' },
  { county: 'Pacific',      label: 'Pacific County',      url: 'https://pacific.wajaildata.org/' },
  { county: 'Cowlitz',      label: 'Cowlitz County',      url: 'https://cowlitz.wajaildata.org/' },
  { county: 'Wahkiakum',    label: 'Wahkiakum County',    url: 'https://wahkiakum.wajaildata.org/' },
  { county: 'Lewis',        label: 'Lewis County',        url: 'https://lewis.wajaildata.org/' },
  { county: 'Clark',        label: 'Clark County',        url: 'https://clark.wajaildata.org/' },
  { county: 'Skagit',       label: 'Skagit County',       url: 'https://skagit.wajaildata.org/' },
  { county: 'Kittitas',     label: 'Kittitas County',     url: 'https://kittitas.wajaildata.org/' },
  { county: 'Ferry',        label: 'Ferry County',        url: 'https://www.ferry-county.com/law_and_justice/sheriff/jail/inmate_roster.php#outer-387', roster: true },
  { county: 'Stevens',      label: 'Stevens County',      url: 'https://stevenscountywa.municipalone.com/20972/Inmate-Roster', roster: true },
  { county: 'Lincoln',      label: 'Lincoln County',      url: 'https://omsweb.public-safety-cloud.com/jtclientweb/jailtracker/index/Lincoln_County_WA', roster: true },
  { county: 'Benton',       label: 'Benton County',       url: 'https://www.bentoncountywa.gov/departments/administration/corrections/daily_jail_roster.php', roster: true },
  { county: 'Chelan',       label: 'Chelan County',       url: 'https://www.co.chelan.wa.us/regional-jail/inmate-list', roster: true },
  { county: 'Franklin',     label: 'Franklin County',     url: 'https://inmateroster.bipintc.org/NewWorld.InmateInquiry/WA0110000', roster: true },
  { county: 'Grant',        label: 'Grant County',        url: 'https://www.grantcountywa.gov/1538/Jail-Inmate-Roster', roster: true },
  { county: 'Island',       label: 'Island County',       url: 'https://islandcountywa.gov/1174/Jail-Roster', roster: true },
  { county: 'Okanogan',     label: 'Okanogan County',     url: 'https://www.okanogancounty.gov/291/Booking-Inmate-Log', roster: true },
  { county: 'Skamania',     label: 'Skamania County',     url: 'https://www.skamaniacounty.gov/Home/Components/ServiceDirectory/ServiceDirectory/100/', roster: true },
  { county: 'Snohomish',    label: 'Snohomish County',    url: 'https://snohomishcountywa.gov/3474/Jail-Register-Bail-Information', roster: true },
  { county: 'Spokane',      label: 'Spokane County',      url: 'https://cp.spokanecounty.org/detentionservices/inmateroster.aspx', roster: true },
  { county: 'Walla Walla',  label: 'Walla Walla County',  url: 'https://portal.ci.walla-walla.wa.us:9843/NewWorld.InmateInquiry/wallawalla?Page=1', roster: true },
  { county: 'Whitman',      label: 'Whitman County',      url: 'https://www.whitmancountyjail.org/', roster: true },
  { county: 'Yakima',       label: 'Yakima County',       url: 'https://www.yakimacounty.us/2240/Inmate-Lookup', roster: true },
  { county: null,           label: 'Nisqually Tribe',     url: 'https://nisqually.wajaildata.org/', marker: 'nisqually' }
];

// Counties we checked that have no online roster to monitor.
const NO_ONLINE_ROSTER = {
  Klickitat:      'No online roster — posted in the jail lobby',
  'Pend Oreille': 'No online roster',
  Asotin:         'No online roster',
  Adams:          'Roster only in the Sheriff\'s mobile app',
  Columbia:       'Jail closed 2023 — inmates held in Walla Walla',
  Douglas:        'No jail — inmates held in Chelan and Okanogan',
  Garfield:       'Jail closed',
  'San Juan':     'Holding facility only — longer stays go to SCORE'
};

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const hint = m => m.roster ? 'open county roster' : 'open monitor';

function linkAttrs(m) {
  return m.internal ? `href="${escapeHtml(m.url)}"` : `href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer"`;
}

export const HUB_MAP_CSS = `
    .wa-map { display: block; width: 100%; max-width: 820px; height: auto; margin: 0 auto; }
    .wa-map .county { fill: var(--map-none); stroke: #FFFFFF; stroke-width: 1; stroke-linejoin: round; }
    .wa-map a .county { fill: var(--map-roster); cursor: pointer; transition: fill 0.15s; }
    .wa-map a.monitored .county { fill: var(--map-monitored); }
    .wa-map a:hover .county, .wa-map a:focus-visible .county, .wa-map a.is-active .county { fill: var(--gold-light); }
    .wa-map a:focus { outline: none; }
    .wa-map a:focus-visible .county { stroke: var(--ink); stroke-width: 2; }
    .wa-map .marker { fill: var(--gold-light); stroke: #FFFFFF; stroke-width: 2; cursor: pointer; }
    .wa-map a:hover .marker, .wa-map a:focus-visible .marker, .wa-map a.is-active .marker { fill: var(--ink); }
    .map-caption { min-height: 1.5em; margin-top: 10px; text-align: center; font-size: 15px; font-weight: 700; color: var(--ink); }
    .map-caption .muted { font-weight: 400; color: var(--muted); }
    .map-legend { list-style: none; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 22px; margin-top: 10px; font-size: 12px; color: var(--text); }
    .map-legend li { display: inline-flex; align-items: center; gap: 8px; }
    .swatch { width: 14px; height: 14px; display: inline-block; box-sizing: border-box; }
    .section-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 16px; }
    .section-head h2 { font-family: 'Times New Roman', Times, serif; letter-spacing: -0.4px; font-weight: 700; font-size: 30px; color: var(--ink); }
    .section-note { font-size: 14px; color: var(--muted); }
    .monitor-list { list-style: none; margin-top: 8px; display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); column-gap: 40px; border-top: 2px solid var(--ink); }
    .monitor-list li { border-bottom: 1px solid var(--rule); }
    .monitor-list a { min-height: 52px; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 6px; text-decoration: none; }
    .monitor-list a:hover, .monitor-list a.is-active, .monitor-list a:focus-visible { background: var(--row-hover); }
    .monitor-name { font-family: 'Times New Roman', Times, serif; letter-spacing: -0.4px; font-weight: 700; font-size: 20px; color: var(--ink); text-decoration: underline; text-decoration-color: transparent; text-decoration-thickness: 2px; text-underline-offset: 4px; }
    .monitor-list a:hover .monitor-name, .monitor-list a.is-active .monitor-name { text-decoration-color: var(--gold-light); }
    .monitor-count { display: inline-flex; align-items: center; gap: 10px; font-size: 15px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .monitor-count b { color: var(--ink); font-weight: 700; }
    .roster-links { font-size: 16px; line-height: 2.1; }
    .roster-links a { display: inline-block; padding: 4px 2px; margin-right: 14px; font-weight: 700; color: var(--ink); text-decoration: underline; text-decoration-color: var(--gold-light); text-decoration-thickness: 2px; text-underline-offset: 4px; }
    .roster-links a:hover, .roster-links a.is-active { color: var(--gold); }`;

const ARROW = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--gold)"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';

const shortName = m => m.label.replace(/ County$/, '');

// The map (each monitored county is a link), a caption naming whatever is
// hovered/focused, a legend, then the same monitors as a ruled list with
// their live in-custody counts, then the county roster links and the
// counties with no online roster. The list is the accessible/readable
// alternative to the map and the easy target on phones.
//
// `counts` maps a monitor's url to its in-custody number, or to a short
// note string for a monitor that publishes no count (King). Missing means
// the count couldn't be fetched.
export function renderHubMap(counts = {}) {
  const byCounty = new Map(HUB_MONITORS.filter(m => m.county).map(m => [m.county, m]));
  const nisqually = HUB_MONITORS.find(m => m.marker === 'nisqually');
  const monitoredCounties = HUB_MONITORS.filter(m => m.county && !m.roster).length;
  const rosterCounties = HUB_MONITORS.filter(m => m.county && m.roster).length;

  const shapes = MAP.counties.map(c => {
    const m = byCounty.get(c.name);
    if (!m) {
      const note = NO_ONLINE_ROSTER[c.name] || 'Not monitored';
      // tabindex -1: Chrome makes titled SVG shapes focusable, which would
      // put a dead stop for every unmonitored county in the keyboard tab order before the real links.
      return `<path class="county" tabindex="-1" d="${c.d}" data-name="${escapeHtml(c.name)} County" data-note="${escapeHtml(note)}"><title>${escapeHtml(c.name)} County — ${escapeHtml(note)}</title></path>`;
    }
    return `<a ${linkAttrs(m)}${m.roster ? '' : ' class="monitored"'} aria-label="${escapeHtml(m.label)} ${m.roster ? 'jail roster' : 'jail monitor'}" data-name="${escapeHtml(m.label)}" data-hint="${hint(m)}"><path class="county" d="${c.d}"><title>${escapeHtml(m.label)} — ${hint(m)}</title></path></a>`;
  }).join('');

  const marker = nisqually
    ? `<a ${linkAttrs(nisqually)} aria-label="${escapeHtml(nisqually.label)} jail monitor" data-name="${escapeHtml(nisqually.label)}" data-hint="${hint(nisqually)}"><circle class="marker" cx="${MAP.nisqually.x}" cy="${MAP.nisqually.y}" r="5"><title>${escapeHtml(nisqually.label)} — open monitor</title></circle></a>`
    : '';

  const byLabel = (a, b) => a.label.localeCompare(b.label);

  const monitorRows = HUB_MONITORS.filter(m => !m.roster).sort(byLabel).map(m => {
    const n = counts[m.url];
    // A number is a live count; a string is a standing note (King publishes
    // no in-custody count); missing means the fetch hasn't worked yet.
    const count = typeof n === 'number'
      ? `<b>${n.toLocaleString('en-US')}</b>&nbsp;in custody`
      : `<span>${escapeHtml(typeof n === 'string' ? n : 'count unavailable')}</span>`;
    return `<li><a ${linkAttrs(m)} data-name="${escapeHtml(m.label)}" data-hint="${hint(m)}"><span class="monitor-name">${escapeHtml(shortName(m))}</span><span class="monitor-count">${count}${ARROW}</span></a></li>`;
  }).join('');

  const rosterLinks = HUB_MONITORS.filter(m => m.roster).sort(byLabel)
    .map(m => `<a ${linkAttrs(m)} data-name="${escapeHtml(m.label)}" data-hint="${hint(m)}">${escapeHtml(shortName(m))}</a>`)
    .join(' ');

  const noRoster = Object.keys(NO_ONLINE_ROSTER).sort()
    .map(n => `<span title="${escapeHtml(NO_ONLINE_ROSTER[n])}">${escapeHtml(n)}</span>`)
    .join(', ');

  return `
    <section class="map-section" aria-label="Map of coverage">
      <svg class="wa-map" viewBox="0 0 ${MAP.width} ${MAP.height}" role="img" aria-labelledby="wa-map-title">
        <title id="wa-map-title">Map of Washington counties with jail monitors</title>
        ${shapes}${marker}
      </svg>
      <div class="map-caption" id="map-caption"><span class="muted">Tap a county to open its jail monitor</span></div>
      <ul class="map-legend" aria-label="Map legend">
        <li><i class="swatch" style="background:var(--map-monitored)"></i>Actively monitored (${monitoredCounties} counties)</li>
        <li><i class="swatch" style="background:var(--map-roster)"></i>County roster link (${rosterCounties} counties)</li>
        <li><i class="swatch" style="background:var(--map-none);border:1px solid var(--map-none-edge)"></i>No online roster</li>
        <li><i class="swatch" style="background:var(--gold-light);border-radius:50%"></i>Nisqually tribal jail (monitored)</li>
      </ul>
    </section>
    <section class="counties-section" id="counties" aria-labelledby="counties-title">
      <div class="section-head">
        <h2 id="counties-title">Monitored jails</h2>
        <span class="section-note">People in custody at last check</span>
      </div>
      <ul class="monitor-list">${monitorRows}</ul>
    </section>
    <section class="rosters-section" aria-labelledby="rosters-title">
      <div class="section-head"><h2 id="rosters-title" style="font-size:22px">Other county rosters</h2></div>
      <p class="section-note">We don't monitor these yet. Each opens the county's own roster in a new tab.</p>
      <p class="roster-links">${rosterLinks}</p>
      <p class="section-note">No online roster: ${noRoster}.</p>
    </section>
    <script>
      // Name whatever county or list item is hovered/focused, and highlight
      // its twin (map shape <-> list row) so the two read as one.
      (function () {
        var caption = document.getElementById('map-caption');
        var idle = caption.innerHTML;
        var all = document.querySelectorAll('.wa-map [data-name], .monitor-list [data-name], .roster-links [data-name]');
        function show(el) {
          var name = el.getAttribute('data-name'), note = el.getAttribute('data-note');
          caption.innerHTML = '';
          caption.appendChild(document.createTextNode(name));
          var sub = document.createElement('span');
          sub.className = 'muted';
          sub.textContent = ' — ' + (note || el.getAttribute('data-hint') + ' →');
          caption.appendChild(sub);
          all.forEach(function (o) { o.classList.toggle('is-active', o.getAttribute('data-name') === name && !note); });
        }
        function clear() { caption.innerHTML = idle; all.forEach(function (o) { o.classList.remove('is-active'); }); }
        all.forEach(function (el) {
          el.addEventListener('mouseenter', function () { show(el); });
          // Keyboard focus only — after a mouse click opens a monitor in a
          // new tab, the clicked county shouldn't stay highlighted here.
          el.addEventListener('focus', function () { if (el.matches(':focus-visible')) show(el); });
          el.addEventListener('mouseleave', clear);
          el.addEventListener('blur', clear);
        });
      })();
    </script>`;
}
