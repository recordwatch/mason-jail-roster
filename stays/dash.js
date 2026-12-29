// Small stand-in for the dashboard runtime this page was first built on.
// Loads data.json, then runs the drawings in app.js whenever a choice or the width changes.
// The picked jail and settings live in the URL, so a link opens on the same view.
(function () {
  const sets = {}, calcs = {}, draws = [], watchers = [];
  let ready = false, version = 0;
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const drawOne = (name) => {
    for (const [n, fn] of draws) if (n === name) document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
      if (el.closest('[hidden]')) return;
      try { fn(el); } catch (e) { console.error(name, e); }
    });
  };
  const run = () => { if (!ready) return; watchers.forEach((fn) => fn()); new Set(draws.map((d) => d[0])).forEach(drawOne); };
  window.dash = {
    data(id) {
      if (!ready) return {status: 'loading', data: []};
      const c = calcs[id];
      if (c) { if (c.version !== version) { c.result = c.fn(...c.inputs.map((i) => sets[i])); c.version = version; } return {status: 'ok', data: c.result}; }
      return sets[id] ? {status: 'ok', data: sets[id]} : {status: 'missing', data: []};
    },
    calc(id, o) { calcs[id] = o; },
    draw(name, fn) { if (fn) draws.push([name, fn]); else if (ready) drawOne(name); },
    onData(fn) { watchers.push(fn); },
    params: () => params,
    setParams(next) {
      for (const [k, v] of Object.entries(next)) { if (v === null || v === undefined) delete params[k]; else params[k] = String(v); }
      version++;
      const q = new URLSearchParams(params).toString();
      history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
      run();
    },
    setLink(id) { history.replaceState(null, '', location.pathname + location.search + '#' + id); }
  };
  const unpack = (t) => { const cols = Object.entries(t), n = cols[0][1].v.length, rows = new Array(n); for (let i = 0; i < n; i++) { const r = {}; for (const [k, c] of cols) r[k] = c.d ? c.d[c.v[i]] || null : c.v[i]; rows[i] = r; } return rows; };
  let timer, last = innerWidth;
  addEventListener('resize', () => { if (innerWidth === last) return; last = innerWidth; clearTimeout(timer); timer = setTimeout(run, 120); });
  addEventListener('DOMContentLoaded', () => {
    Promise.all([fetch('/stays/data.json?v=20261229').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }), document.fonts.load('400 13px "WJ Text"')]).then(([d]) => {
      for (const k in d) sets[k] = unpack(d[k]);
      if (params.jail && !sets.jails.some((r) => r.jail === params.jail)) delete params.jail;
      ready = true; run();
      if (location.hash) { const e = document.getElementById(location.hash.slice(1)); if (e) e.scrollIntoView(); }
    }).catch((e) => { console.error(e); const m = document.createElement('p'); m.className = 'fail-msg'; m.setAttribute('role', 'alert'); m.textContent = 'The numbers did not load. Try refreshing the page.'; document.querySelector('.wj .hero').after(m); });
  });
})();
