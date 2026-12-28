// Shared "front page" chrome for the wajaildata.org pages served by this app:
// the light/dark palette, the dateline + masthead, and the dark-mode toggle.
// The hub (/api/status) and the Mason roster (/api/history) are built from
// these, so a tweak here (spacing, a color) lands on every page at once.
import { HUB_THEME_VARS } from './theme.js';

// Applies a saved theme before the page paints, so it never flashes light.
// Goes in <head>, ahead of the stylesheet.
export const THEME_HEAD_SCRIPT = `<script>
    try { var t = localStorage.getItem('hub-theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch (e) {}
  </script>`;

export const BASE_CSS = `
    ${HUB_THEME_VARS}
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { overflow-x: hidden; width: 100%; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 1.5; background: var(--paper); color: var(--text); }
    a { color: var(--ink); }
    a:hover { color: var(--gold); }
    .wrapper { max-width: 1120px; margin: 0 auto; padding: 0 20px 56px; }
    .serif { font-family: 'Times New Roman', Times, serif; letter-spacing: -0.4px; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .dateline { padding-top: 18px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
    .dateline a { color: var(--muted); font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; text-decoration: none; }
    .dateline a:hover { color: var(--gold); }
    .live { display: inline-flex; align-items: center; gap: 8px; }
    .live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--live); }
    .masthead { margin-top: 10px; border-top: 1px solid var(--ink); border-bottom: 4px double var(--ink); padding: 12px 0 10px; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 24px; }
    .masthead .title { font-weight: 700; font-size: 50px; line-height: 1.1; color: var(--ink); text-decoration: none; }
    .masthead nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .masthead nav a { padding: 8px 12px; font-size: 14px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; text-decoration: none; border: 1.5px solid var(--rule-strong); border-radius: 4px; }
    .masthead nav a:hover { border-color: var(--ink); }
    .masthead nav a[aria-current="page"] { color: var(--gold); border-color: var(--gold); }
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
    /* Stats table on a raised panel (hub, statistics). */
    .ledger-card { margin-top: 28px; max-width: 720px; padding: 6px 20px; background: var(--ledger-bg); border: 1px solid var(--ledger-edge); border-radius: 10px; }
    .ledger { width: 100%; border-collapse: collapse; border-top: 2px solid var(--ledger-top); }
    .ledger th, .ledger td { padding: 14px 4px; border-bottom: 1px solid var(--rule); vertical-align: baseline; }
    .ledger tr:last-child th, .ledger tr:last-child td { border-bottom-color: var(--ledger-last); }
    .ledger th { text-align: left; font-size: 17px; font-weight: 400; color: var(--ink); }
    .ledger th span { display: block; font-size: 14px; font-weight: 400; color: var(--muted); }
    .ledger td { text-align: right; font-size: 34px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ledger td.gold { color: var(--gold); }
    @media (max-width: 600px) {
      .masthead .title { font-size: 38px; }
      .ledger th { font-size: 16px; }
      .ledger td { font-size: 28px; }
    }`;

const TOGGLE_BUTTON = `<button type="button" class="theme-toggle" id="theme-toggle" aria-label="Switch to dark mode">
            <svg class="moon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
            <svg class="sun" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
          </button>`;

// Wires up the toggle. Goes after the masthead.
export const THEME_TOGGLE_SCRIPT = `<script>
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
    </script>`;

// The dateline (left and right, HTML) above a masthead with the page title
// and its nav links ({ href, label, current }), ending with the toggle.
export function renderMasthead({ dateLeft, dateRight, title, titleHref, nav }) {
  const links = nav.map(n =>
    `<a href="${n.href}"${n.current ? ' aria-current="page"' : ''}>${n.label}</a>`).join('\n          ');
  return `<header>
      <div class="dateline">
        <span>${dateLeft}</span>
        <span>${dateRight}</span>
      </div>
      <div class="masthead">
        <a class="title serif" href="${titleHref}">${title}</a>
        <nav aria-label="Main">
          ${links}
          ${TOGGLE_BUTTON}
        </nav>
      </div>
    </header>
    ${THEME_TOGGLE_SCRIPT}`;
}

export const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Today's date as the dateline shows it, in Pacific time.
export const todayLinePST = () => new Date().toLocaleDateString('en-US',
  { timeZone: 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
