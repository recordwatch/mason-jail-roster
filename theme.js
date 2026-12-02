// Site color palette. Every page's <style> starts with THEME_VARS, and CSS
// refers to colors as var(--name), so changing a color here changes it everywhere.
// Base swatches: gold #DAAF60, khaki #A49A69, olive #556548, teal #1D403A, ink #092530.
export const COLORS = {
  bg: '#092530',          // page background (ink)
  card: '#0E2F38',        // cards, rows, inputs
  cardDeep: '#0C2A33',    // stat tiles inside cards
  border: '#1D403A',      // borders and dividers (teal)
  hover: '#556548',       // button hover, buttons, bars (olive)
  hoverLight: '#6B7A5A',  // hover on olive buttons
  muted: '#A49A69',       // labels, timestamps (khaki)
  text: '#D6D0B4',        // body text
  head: '#F2EBD3',        // headings, names (cream)
  accent: '#DAAF60',      // links, numbers, highlights (gold)
  released: '#C9BD8A',    // released badge and row edge
  mapNone: '#143840',     // county with no online roster
  mapNoneEdge: '#24483F',
  mapRoster: '#24483F',   // county with a roster link
  mapRosterEdge: '#35594F',
  mapMonitored: '#7F8F5C' // county we actively monitor
};

export const PIE_CHART_COLORS = ['#DAAF60', '#556548', '#A49A69', '#2E6355', '#F2EBD3', '#8C7A3E', '#7F9468', '#C9BD8A', '#3F7A6B', '#6E5A2E'];

const toVar = (k) => '--' + k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

export const THEME_VARS = `:root { ${Object.entries(COLORS).map(([k, v]) => `${toVar(k)}: ${v};`).join(' ')} }`;

// Light "front page" palette for the wajaildata.org hub (/api/status). Kept
// separate from COLORS so the Mason roster and stats pages keep their look
// until they're redesigned too. Every text color here passes 4.5:1 on paper
// and card; the three map fills differ by at least 3:1 from each other.
export const HUB_COLORS = {
  paper: '#F7F4EC',       // page background
  ink: '#092530',         // headings, masthead, rules
  text: '#33474C',        // body text
  muted: '#5F6B5C',       // datelines, notes, legend
  rule: '#DDD6C4',        // thin row dividers
  ruleStrong: '#CFC8B5',  // section dividers
  rowHover: '#F1ECDF',
  gold: '#8A5F16',        // headline number, arrows (text-safe gold)
  goldLight: '#C99A3A',   // underlines, Nisqually marker, map hover (decor only)
  live: '#2E7D4F',        // "running" dot
  warn: '#9A3412',        // warrant tag (6.6:1 on paper)
  bar: '#556548',         // chart bars (5.7:1 on paper)
  errBg: '#FBEAE5',       // form error notice
  errEdge: '#C9826C',
  errText: '#7A2E1A',
  mapMonitored: '#163530',
  mapRoster: '#768A62',
  mapNone: '#F2EFE6',
  mapNoneEdge: '#CFC8B5',
  mapStroke: '#FFFFFF',   // county borders
  buttonHover: '#1D403A', // Contact button hover background
  // Stats table sits on a raised panel in both themes.
  ledgerBg: '#FFFFFF',
  ledgerEdge: '#E3DDCC',
  ledgerTop: 'transparent',
  ledgerLast: 'transparent'
};

// Dark version of the same hub palette (same keys). Text colors pass 4.5:1
// on paper; map fills again differ by at least 3:1 from each other, with
// monitored counties the most prominent.
export const HUB_DARK_COLORS = {
  paper: '#0B2530',
  ink: '#F2EBD3',
  text: '#D6D0B4',
  muted: '#A9A27A',
  rule: '#1E3F45',
  ruleStrong: '#2A4F55',
  rowHover: '#10303A',
  gold: '#DAAF60',
  goldLight: '#DAAF60',
  live: '#4CAF7A',
  warn: '#E8865A',
  bar: '#C9B77A',
  errBg: '#2A1B1B',
  errEdge: '#6B3434',
  errText: '#F0C9C9',
  mapMonitored: '#F0E6C2',
  mapRoster: '#668A77',
  mapNone: '#12323B',
  mapNoneEdge: '#2A4F55',
  mapStroke: '#0B2530',
  buttonHover: '#DAAF60',
  ledgerBg: '#12343F',
  ledgerEdge: '#2A4F55',
  ledgerTop: 'transparent',
  ledgerLast: 'transparent'
};

const varsOf = colors => Object.entries(colors).map(([k, v]) => `${toVar(k)}: ${v};`).join(' ');

// Light by default; dark when the visitor's device prefers it, unless they
// picked a theme with the toggle (stored as data-theme on <html>).
export const HUB_THEME_VARS = `:root { ${varsOf(HUB_COLORS)} color-scheme: light; }
    @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${varsOf(HUB_DARK_COLORS)} color-scheme: dark; } }
    :root[data-theme="dark"] { ${varsOf(HUB_DARK_COLORS)} color-scheme: dark; }`;
