// Shared "front page" chrome for the wajaildata.org pages served by this app:
// the light/dark palette, the dateline + masthead, and the dark-mode toggle.
// The hub (/api/status) and the Mason roster (/api/history) are built from
// these, so a tweak here (spacing, a color) lands on every page at once.
import { HUB_THEME_VARS, GRAY_THEME_VARS } from './theme.js';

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
export function renderMasthead({ dateLeft, dateRight, title, titleHref, nav, light = false }) {
  const links = nav.map(n =>
    `<a href="${n.href}"${n.current ? ' aria-current="page"' : ''}>${n.label}</a>`).join('\n          ');
  // light: the light-only gray look (no dark toggle, bar wrapped in .gray-bar).
  const header = `<header>
      <div class="dateline">
        <span>${dateLeft}</span>
        <span>${dateRight}</span>
      </div>
      <div class="masthead">
        <a class="title serif" href="${titleHref}">${title}</a>
        <nav aria-label="Main">
          ${links}${light ? '' : `
          ${TOGGLE_BUTTON}`}
        </nav>
      </div>
    </header>`;
  return light
    ? `<div class="gray-bar">\n    ${header}\n    </div>`
    : `${header}
    ${THEME_TOGGLE_SCRIPT}`;
}

export const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Today's date as the dateline shows it, in Pacific time.
export const todayLinePST = () => new Date().toLocaleDateString('en-US',
  { timeZone: 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

// Gray look: add after BASE_CSS. Fonts are served by the /stays route.
// Masthead becomes a solid gray bar; headings use a tall narrow face.
export const GRAY_CSS = `
    ${GRAY_THEME_VARS}
    @font-face { font-family: 'WJ Head'; src: url('/stays/barlowcond.woff2') format('woff2'); font-weight: 600; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato400.woff2') format('woff2'); font-weight: 400; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato700.woff2') format('woff2'); font-weight: 700; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato900.woff2') format('woff2'); font-weight: 900; font-display: swap; }
    body { font-family: 'WJ Body', Lato, 'Helvetica Neue', Arial, sans-serif; }
    .serif { font-family: 'WJ Body', Lato, Arial, sans-serif; letter-spacing: 0; }
    h1, h2, h3, .masthead .title, .section-head h2, .monitor-name { font-family: 'WJ Head', 'Barlow Condensed', 'Arial Narrow', sans-serif !important; font-weight: 600 !important; text-transform: uppercase; letter-spacing: 0.01em !important; }
    .gray-bar { background: #3A3B40; color: #FFFFFF; box-shadow: 0 0 0 100vmax #3A3B40; clip-path: inset(0 -100vmax); padding-bottom: 16px; }
    :root[data-theme="dark"] .gray-bar { background: #232427; box-shadow: 0 0 0 100vmax #232427; }
    @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .gray-bar { background: #232427; box-shadow: 0 0 0 100vmax #232427; } }
    .gray-bar .dateline, .gray-bar .dateline a { color: #D0D3D8; }
    .gray-bar .masthead { border-top-color: #8A8F97; border-bottom: 0; }
    .gray-bar .masthead .title { color: #FFFFFF; font-size: 64px; line-height: 0.95; }
    .gray-bar .masthead nav a { color: #FFFFFF; border-color: #C3C9D1; }
    .gray-bar .masthead nav a:hover { border-color: #FFFFFF; background: #46474C; }
    .gray-bar .masthead nav a[aria-current="page"] { color: #F0C25B; border-color: #F0C25B; }
    .gray-bar .theme-toggle { color: #FFFFFF; border-color: #C3C9D1; }
    .gray-bar .theme-toggle:hover { border-color: #FFFFFF; }
    .section-head h2 { font-size: 40px; }
    .monitor-name { font-size: 22px; }
    .ledger td { font-weight: 900; }
    .monitor-count svg { color: var(--muted); }
    .lede h1 { font-family: 'WJ Body', Lato, Arial, sans-serif !important; text-transform: none; font-weight: 700 !important; letter-spacing: 0 !important; }
    @media (max-width: 600px) { .gray-bar .masthead .title { font-size: 46px; } }`;


// Light-only gray look for the Mason roster, Mason statistics and Contact
// pages (user's call 2026-12-30: no dark mode, cream page). Add after
// BASE_CSS, and pass light: true to renderMasthead. The variables use
// :root:root:root so they win over BASE_CSS's dark-mode rules even if a
// visitor still has a saved dark choice. Names are Cardo italic in a lighter
// card, as on the county sites; the double line under the header stays.
// Text colors pass 4.5:1 on the cream paper and on the white panel.
export const GRAY_LIGHT_CSS = `
    :root:root:root {
      --paper: #F2EFE6; --ink: #3A3B40; --text: #2B2E33; --muted: #5C636D;
      --rule: #DDD8CA; --rule-strong: #C2BCAA; --row-hover: #E9E5D9;
      --gold: #B3302A; --gold-light: #DFAE45; --live: #26703A; --warn: #AD2A2E; --bar: #46474C;
      --err-bg: #FBEAEA; --err-edge: #D08A86; --err-text: #7A2420;
      --button-hover: #2F3034; --ledger-bg: #FFFFFF; --ledger-edge: #DDD8CA;
      --name-box: #AFA894; --name-fill: #FBF9F4;
      color-scheme: light;
    }
    @font-face { font-family: 'WJ Head'; src: url('/stays/barlowcond.woff2') format('woff2'); font-weight: 600; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato400.woff2') format('woff2'); font-weight: 400; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato700.woff2') format('woff2'); font-weight: 700; font-display: swap; }
    @font-face { font-family: 'WJ Body'; src: url('/stays/lato900.woff2') format('woff2'); font-weight: 900; font-display: swap; }
    @font-face { font-family: 'Cardo'; src: url('/fonts/Cardo-Italic-latin.woff2') format('woff2'); font-style: italic; font-weight: 400; font-display: swap; unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
    @font-face { font-family: 'Cardo'; src: url('/fonts/Cardo-Italic-latin-ext.woff2') format('woff2'); font-style: italic; font-weight: 400; font-display: swap; unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }
    body { font-family: 'WJ Body', Lato, 'Helvetica Neue', Arial, sans-serif; }
    .serif { font-family: 'WJ Body', Lato, Arial, sans-serif; letter-spacing: 0; }
    h1, h2, h3, .masthead .title, .date-label { font-family: 'WJ Head', 'Barlow Condensed', 'Arial Narrow', sans-serif !important; font-weight: 600 !important; text-transform: uppercase; letter-spacing: 0.01em !important; }
    .lede p { font-weight: 700; letter-spacing: 0 !important; }
    .gray-bar { position: relative; isolation: isolate; color: #FFFFFF; padding-bottom: 16px; }
    .gray-bar::before { content: ''; position: absolute; z-index: -1; top: 0; bottom: 0; left: 50%; width: 100vw; margin-left: -50vw; background: #3A3B40; }
    .gray-bar .dateline, .gray-bar .dateline a { color: #D0D3D8; }
    .gray-bar .live-dot { background: #86C995; }
    .gray-bar .masthead { border-top-color: #8A8F97; border-bottom-color: #C3C9D1; }
    .gray-bar .masthead .title { color: #FFFFFF; font-size: 64px; line-height: 0.95; }
    .gray-bar .masthead nav a { color: #FFFFFF; border-color: #C3C9D1; }
    .gray-bar .masthead nav a:hover { border-color: #FFFFFF; background: #46474C; color: #FFFFFF; }
    .gray-bar .masthead nav a[aria-current="page"] { color: #F0C25B; border-color: #F0C25B; }
    .ledger td, .day-count, .hbar-value { font-family: 'WJ Body', Lato, Arial, sans-serif; font-weight: 900; }
    .hbar-value span { font-family: 'WJ Body', Lato, Arial, sans-serif; font-weight: 400; }
    .inmate-name { display: inline-block; font-family: 'Cardo', 'Times New Roman', Times, serif; font-style: italic; font-weight: 700; font-size: 22px; line-height: 1.25; color: var(--ink); background: var(--name-fill); border: 2px solid var(--name-box); border-radius: 4px; padding: 2px 12px 4px; }
    input, textarea, form button { font-family: 'WJ Body', Lato, Arial, sans-serif !important; }
    .section-label { font-size: 15px !important; letter-spacing: 0.08em !important; }
    @media (max-width: 600px) { .gray-bar .masthead .title { font-size: 46px; } }`;
