(function () {
  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const fI = d3.format(','), f1 = (v) => (Number.isInteger(+v) ? fI(+v) : d3.format(',.1f')(+v));
  const Q = 'var(--quick)', HI = 'var(--hi)', M = 'var(--mid)', L = 'var(--long)';
  const all = (s) => document.querySelectorAll('.wj ' + s);
  const esc = (s) => String(s).replace(/[%&=]/g, encodeURIComponent);
  const rows = (id) => { const d = dash.data(id); return d.status === 'ok' && d.data ? d.data : []; };
  const P = () => dash.params();
  const cur = () => P().jail || (rows('jails').some((r) => r.jail === 'Pierce') ? 'Pierce' : (rows('jails')[0] || {}).jail);
  const other = () => { const o = P().vs, c = cur(); if (o && o !== c) return o; return c === 'King · SCORE' ? 'Pierce' : 'King · SCORE'; };
  const short = (j) => String(j).replace('King · ', '').replace(' (county jail)', '');
  const hl = (h) => (h === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : (h - 12) + 'p');
  const css = (el, v) => getComputedStyle(el).getPropertyValue(v).trim();
  // redraw only when something this drawing uses has changed
  const draw = (name, id, deps, fn) => dash.draw(name, (el) => {
    const d = dash.data(id);
    if (d.status !== 'ok') { el._k = null; el.replaceChildren(); if (d.status === 'error') { const m = document.createElement('div'); m.className = 'fail-msg'; m.textContent = 'Failed to load'; el.appendChild(m); } return; }
    const k = JSON.stringify([el.clientWidth, d.data.length, ...deps(el)]);
    if (el._k === k && el.firstChild) return;
    el._k = k; el.replaceChildren(); fn(el, d.data);
  });
  const base = (el, H, label) => { const W = el.clientWidth || 600; return [W, d3.select(el).append('svg').attr('width', '100%').attr('height', H).attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', label)]; };
  const tipper = (el) => {
    const t = document.createElement('div'); t.className = 'tip'; t.hidden = true; el.appendChild(t);
    return {
      show(ev, title, lines) {
        t.replaceChildren(); const a = document.createElement('div'); a.className = 't'; a.textContent = title; t.appendChild(a);
        lines.forEach((l) => { const e = document.createElement('div'); if (Array.isArray(l)) { const s = document.createElement('i'); s.className = 'k'; s.style.background = l[0]; e.append(s, l[1]); } else e.textContent = l; t.appendChild(e); });
        t.hidden = false; const [x, y] = d3.pointer(ev, el); t.style.left = Math.max(0, Math.min(el.clientWidth - t.offsetWidth, x + 14)) + 'px'; t.style.top = Math.max(0, y - t.offsetHeight - 10) + 'px';
      },
      hide() { t.hidden = true; }
    };
  };
  const width = (svg, texts, cls) => { const g = svg.append('g'); const w = d3.max(g.selectAll('text').data(texts).join('text').attr('class', cls || null).text((d) => d).nodes(), (n) => n.getComputedTextLength()) || 0; g.remove(); return Math.ceil(w * 1.08); };
  const is = (b, c) => (c === 'Missed court only' ? num(b.court) === 1 : b.charge === c);
  const pick = (j) => dash.setParams({jail: j});

  // ---------- worked-out numbers
  dash.calc('span', {title: 'Range across jails', description: 'Number of jails with stay numbers, how many see most bookings out within 72 hours, and the lowest and highest share of jail time used by the longest 10% of stays.', inputs: ['jails'],
    fn: (jails) => [{jails: jails.length, most: jails.filter((j) => Number(j.pct_72h) > 50).length, top10_lo: d3.min(jails, (j) => Number(j.top10_beddays_pct)), top10_hi: d3.max(jails, (j) => Number(j.top10_beddays_pct))}]});
  dash.calc('total', {title: 'Number of stays', description: 'Rows in the stays file.', inputs: ['bookings'], fn: (bookings) => [{stays: bookings.length}]});
  dash.calc('odds', {title: 'Odds of still being in', description: 'Share of matching past bookings still in after each length of time, with a 95% range (Wilson), and the same share for every booking in the same place.', inputs: ['bookings'],
    fn: (bookings) => {
      const p = dash.params(), jail = p.jail || 'Pierce';
      const place = p.oScope === 'all' ? bookings : bookings.filter((b) => b.jail === jail);
      const oDay = p.oDay ?? '4', like = place.filter((b) => (oDay === 'any' || String(b.day) === oDay) && (!p.oBlock || String(b.block) === p.oBlock) && (!p.oCharge || (p.oCharge === 'Missed court only' ? Number(b.court) === 1 : b.charge === p.oCharge)));
      const steps = [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 30, 36, 42, 48, 60, 72, 84, 96, 120, 144, 168, 216, 264, 336, 408, 480, 600, 720];
      const sorted = (list) => Float64Array.from(list, (b) => Number(b.hours)).sort();
      const a = sorted(like), e = sorted(place), over = (list, t) => list.length - d3.bisectRight(list, t), r1 = (v) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
      return steps.map((t) => {
        const n = a.length, s = n ? over(a, t) / n : 0, z = 1.96, d = 1 + z * z / (n || 1), c = (s + z * z / (2 * (n || 1))) / d, h = z / d * Math.sqrt(s * (1 - s) / (n || 1) + z * z / (4 * (n || 1) * (n || 1)));
        return {hours: t, label: t === 1 ? '1 hour' : t < 48 ? t + ' hours' : t % 24 ? Math.floor(t / 24) + ' and a half days' : t === 168 ? 'a week' : t === 336 ? 'two weeks' : t / 24 + ' days', bookings: n, still_in: r1(100 * s), low: r1(100 * Math.max(0, c - h)), high: r1(100 * Math.min(1, c + h)), everyone: r1(100 * (e.length ? over(e, t) / e.length : 0))};
      });
    }});
  dash.calc('tally', {title: 'Real gaps between two jails', description: 'How many of the measures differ by more than chance would explain (99%).', inputs: ['versus'],
    fn: (versus) => { const p = dash.params(), a = p.jail || 'Pierce', o = p.vs && p.vs !== a ? p.vs : (a === 'King · SCORE' ? 'Pierce' : 'King · SCORE'), v = versus.filter((r) => r.jail === a && r.other === o); return [{real: v.filter((r) => r.verdict === 'real').length, all: v.length}]; }});

  // ---------- controls
  const COURT = [0, 14, 7, 3, 2, 1], BAIL = [0, 500, 1000, 2500, 5000];
  const rule = () => ({c: num(P().wCourt ?? 3), b: num(P().wBail ?? 0), w: P().wWeek === '1' ? 1 : 0});
  const wkey = (j) => { const r = rule(); return `${j}|${COURT[r.c]}|${BAIL[r.b]}|${r.w}`; };
  const at = () => num(P().oAt ?? 16);
  all('select[data-p]').forEach((s) => { s.onchange = () => dash.setParams({[s.dataset.p]: s.value || null}); });
  all('#oAt').forEach((r) => { r.oninput = () => dash.setParams({oAt: r.value}); });
  all('input[data-w]').forEach((r) => { r.oninput = () => dash.setParams(r.dataset.w === 'court' ? {wCourt: r.value} : r.dataset.w === 'bail' ? {wBail: r.value} : {wWeek: r.checked ? '1' : null}); });
  all('[data-go]').forEach((b) => { b.onclick = () => { all('#' + b.dataset.go).forEach((e) => e.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'})); dash.setLink(b.dataset.go); }; });
  all('[data-act="twin"]').forEach((b) => { b.onclick = () => { const t = rows('twins').find((r) => r.jail === cur() && num(r.rank) === 1); if (t) { dash.setParams({vs: t.twin}); all('#versus').forEach((e) => e.scrollIntoView({behavior: 'smooth'})); } }; });
  let sort = {k: 'median_hours', d: -1};
  all('#cmpTable th').forEach((h) => { const go = () => { const k = h.dataset.field; sort = {k, d: sort.k === k ? -sort.d : k === 'jail' ? 1 : -1}; dash.draw('cmpBody'); all('#cmpTable th').forEach((x) => x.setAttribute('aria-sort', x.dataset.field === sort.k ? (sort.d > 0 ? 'ascending' : 'descending') : 'none')); }; h.onclick = go; h.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }; if (h.dataset.field === sort.k) h.setAttribute('aria-sort', 'descending'); });
  let day = 0, timer = null;
  const days = () => [...new Set(rows('replay').map((r) => r.day))].sort();
  const setDay = (d) => { day = d; all('#rDay').forEach((r) => { r.value = d; }); dash.draw('blocks'); dash.draw('rday'); };
  const playing = (on) => { clearInterval(timer); timer = null; if (on) timer = setInterval(() => { const n = days().length; if (day >= n - 1) { playing(false); return; } setDay(day + 1); }, 160); all('[data-play]').forEach((e) => { e.hidden = (e.dataset.play === 'on') !== !!timer; }); };
  all('#playBtn').forEach((b) => { b.onclick = () => { if (!timer && day >= days().length - 1) setDay(0); playing(!timer); }; });
  all('#rDay').forEach((r) => { r.oninput = () => { playing(false); setDay(+r.value); }; });

  dash.onData(() => {
    const c = cur(), j = rows('jails').find((r) => r.jail === c), o = rows('odds')[0];
    all('select[data-p]').forEach((s) => { s.value = P()[s.dataset.p] ?? (s.dataset.p === 'oDay' ? '4' : ''); });
    all('#oAt').forEach((r) => { r.value = at(); });
    all('input[data-w]').forEach((r) => { const v = rule(); if (r.type === 'checkbox') r.checked = !!v.w; else r.value = r.dataset.w === 'court' ? v.c : v.b; });
    if (o) { const n = num(o.bookings), nt = j && j.rough && P().oBlock && P().oScope !== 'all' && n < 20; const st = nt ? 'notime' : n < 20 ? 'few' : 'ok'; all('[data-odds]').forEach((e) => { e.hidden = e.dataset.odds !== st; }); }
    const lv = rows('levers').find((r) => r.jail === c);
    if (rows('levers').length) { all('[data-wi]').forEach((e) => { e.hidden = (e.dataset.wi === 'ok') !== !!lv; }); all('[data-lever]').forEach((e) => { e.hidden = !lv || num(lv[e.dataset.lever]) === 1; }); }
    if (j) all('[data-has]').forEach((e) => { e.hidden = j[e.dataset.has] === null || j[e.dataset.has] === ''; });
    ['hours', 'agencies', 'demographics'].forEach((id) => { if (dash.data(id).status === 'ok') { const has = rows(id).some((r) => r.jail === c); all(`[data-rows="${id}"]`).forEach((e) => { e.hidden = !has; }); } });
    if (rows('twins').length) { const has = rows('twins').some((r) => r.jail === c); all('[data-twin]').forEach((e) => { e.hidden = (e.dataset.twin === 'ok') !== has; }); }
    if (rows('versus').length) { const v = rows('versus').filter((r) => r.jail === c && r.other === other()); all('[data-vs]').forEach((e) => { e.hidden = (e.dataset.vs === 'ok') !== (v.length > 0); }); all('[data-vsmason]').forEach((e) => { e.hidden = c !== 'Mason' && other() !== 'Mason'; }); all('[data-vsclock]').forEach((e) => { e.hidden = !(v[0] && v[0].clock === 'midnight'); }); }
  });

  // ---------- words and numbers
  const put = (el, id, find, where) => { const r = rows(id).find(find); if (where) el.dataset.where = where; const v = r ? r[el.dataset.field] : null; el.textContent = v === null || v === undefined || v === '' ? (el.dataset.blank ? '' : '—') : isNaN(num(v)) ? String(v) : f1(v); };
  dash.draw('s', (el) => put(el, el.dataset.source, () => true));
  dash.draw('v', (el) => put(el, 'tally', () => true));
  dash.draw('jn', (el) => put(el, 'jails', (r) => r.jail === cur(), 'jail=' + esc(cur())));
  dash.draw('k', (el) => put(el, 'jails', (r) => r.jail === cur(), 'jail=' + esc(cur())));
  dash.draw('o', (el) => { const r = rows('odds')[at()]; put(el, 'odds', (x) => x === r, r ? 'hours=' + r.hours : ''); });
  dash.draw('w', (el) => { const k = wkey(el.dataset.scope === 'all' ? 'All jails' : cur()); put(el, 'whatif', (r) => r.key === k, 'key=' + esc(k)); });
  dash.draw('wl', (el) => { const r = rule(); el.textContent = el.dataset.w === 'court' ? (COURT[r.c] ? COURT[r.c] + (COURT[r.c] === 1 ? ' day' : ' days') : 'no limit') : (BAIL[r.b] ? '$' + fI(BAIL[r.b]) + ' or less' : 'off'); });
  dash.draw('rday', (el) => { const d = days()[day]; el.textContent = d ? d3.timeFormat('%a, %b %-d')(new Date(d + 'T12:00')) + ({'2026-10-31': ', Halloween', '2026-11-26': ', Thanksgiving'}[d] || '') : '—'; });
  dash.draw('tw', (el) => { const r = rows('twins').find((x) => x.jail === cur() && num(x.rank) === 1); put(el, 'twins', (x) => x === r, r ? 'key=' + esc(r.key) : ''); });
  dash.draw('jailPick', (sel) => { sel.replaceChildren(...rows('jails').map((r) => r.jail).sort().map((n) => new Option(n))); if (cur()) sel.value = cur(); sel.onchange = () => pick(sel.value); });
  dash.draw('vsPick', (sel) => { sel.replaceChildren(...[...new Set(rows('versus').map((r) => r.jail))].filter((j) => j !== cur()).sort().map((n) => new Option(n))); sel.value = other(); sel.onchange = () => dash.setParams({vs: sel.value}); });
  const charges = (key, first) => (sel) => { sel.replaceChildren(new Option(first, ''), ...[...new Set(rows('bookings').map((r) => r.charge))].filter((c) => c !== 'Not listed').sort().map((n) => new Option(n))); sel.value = P()[key] ?? ''; sel.onchange = () => dash.setParams({[key]: sel.value || null}); };
  dash.draw('oCharge', charges('oCharge', 'Any charge')); dash.draw('sCharge', charges('sCharge', 'Every charge'));

  // ---------- 100 bookings against 100 beds
  draw('cells', 'jails', () => [cur()], (el, data) => {
    const r = data.find((x) => x.jail === cur()); if (!r) return;
    const beds = el.dataset.set === 'beds', q = Math.round(num(beds ? r.short_beddays_pct : r.pct_72h)), l = beds ? Math.round(num(r.top10_beddays_pct)) : 10, mid = 100 - q - l;
    const kind = (i) => (i < q ? 'quick' : i < q + mid ? 'mid' : 'long'), N = {quick: 'Out within 72 hours', mid: 'In between', long: 'The longest 10% of stays'}, V = {quick: q, mid, long: l};
    const svg = d3.select(el).append('svg').attr('viewBox', '0 0 199 199').attr('role', 'img').attr('aria-label', `Of 100 ${beds ? 'days of jail time' : 'bookings'}: ${q} out within 72 hours, ${mid} in between, ${l} the longest 10% of stays`), tip = tipper(el);
    svg.selectAll('rect').data(d3.range(100)).join('rect').attr('x', (i) => (i % 10) * 20).attr('y', (i) => Math.floor(i / 10) * 20).attr('width', 19).attr('height', 19).attr('rx', 1.5).style('fill', (i) => `var(--${kind(i)})`)
      .on('mousemove', (ev, i) => tip.show(ev, r.jail, [[`var(--${kind(i)})`, `${N[kind(i)]}: ${V[kind(i)]} of 100 ${beds ? 'days of jail time' : 'bookings'}`]])).on('mouseleave', tip.hide);
  });

  // ---------- odds curve
  const xt = [[6, '6 h'], [24, '1 day'], [72, '3 days'], [168, '1 week'], [336, '2 weeks'], [720, '30 days']];
  draw('oddsChart', 'odds', () => [cur(), P().oScope, P().oDay, P().oBlock, P().oCharge, at()], (el, data) => {
    if (num(data[0].bookings) < 20) return;
    const H = 340, [W, svg] = base(el, H, 'Share still in by time since booking'), ml = 48, mr = 14, mt = 14, mb = 30;
    const x = d3.scalePow([0, 720], [ml, W - mr]).exponent(0.42), y = d3.scaleLinear([0, 100], [H - mb, mt]), d0 = [{hours: 0, still_in: 100, low: 100, high: 100, everyone: 100}, ...data];
    svg.append('g').selectAll('line').data([0, 25, 50, 75, 100]).join('line').attr('x1', ml).attr('x2', W - mr).attr('y1', y).attr('y2', y).style('stroke', 'var(--grid)');
    svg.append('g').selectAll('text').data([0, 25, 50, 75, 100]).join('text').attr('x', ml - 8).attr('y', y).attr('dy', '.35em').attr('text-anchor', 'end').text((d) => d + '%');
    svg.append('g').selectAll('text').data(W < 420 ? xt.filter((_, i) => i !== 0 && i !== 3) : xt).join('text').attr('x', (d) => x(d[0])).attr('y', H - 8).attr('text-anchor', (d) => (d[0] === 720 ? 'end' : 'middle')).text((d) => d[1]);
    svg.append('path').attr('d', d3.area((r) => x(r.hours), (r) => y(r.low), (r) => y(r.high))(d0)).style('fill', HI).attr('fill-opacity', 0.22);
    svg.append('path').attr('d', d3.line((r) => x(r.hours), (r) => y(r.everyone))(d0)).style('fill', 'none').style('stroke', 'var(--soft)').attr('stroke-width', 1.5).attr('stroke-dasharray', '3 4');
    svg.append('path').attr('d', d3.line((r) => x(r.hours), (r) => y(r.still_in))(d0)).style('fill', 'none').style('stroke', HI).attr('stroke-width', 3).attr('stroke-linejoin', 'round');
    const c = data[at()]; svg.append('line').attr('x1', x(c.hours)).attr('x2', x(c.hours)).attr('y1', mt).attr('y2', H - mb).style('stroke', 'var(--ink)').attr('stroke-width', 1.5);
    svg.append('circle').attr('cx', x(c.hours)).attr('cy', y(c.still_in)).attr('r', 7).style('fill', HI).style('stroke', 'var(--ground)').attr('stroke-width', 2);
    const tip = tipper(el), near = (ev) => d3.leastIndex(data, (r) => Math.abs(x(r.hours) - d3.pointer(ev, svg.node())[0]));
    svg.append('rect').attr('width', W).attr('height', H).style('fill', 'transparent').style('cursor', 'pointer').on('mousemove', (ev) => { const r = data[near(ev)]; tip.show(ev, 'After ' + r.label, [[HI, `Like this: ${r.still_in}% still in`], ['var(--soft)', `Everyone: ${r.everyone}%`]]); }).on('mouseleave', tip.hide).on('click', (ev) => dash.setParams({oAt: String(near(ev))}));
  });

  // ---------- every stay
  const lg = [[1, '1 h'], [6, '6 h'], [24, '1 day'], [72, '3 days'], [168, '1 week'], [720, '30 days'], [2160, '90 days'], [4800, '200 days']];
  draw('dots', 'bookings', () => [cur(), P().sCharge, rows('jails').length], (el, data) => {
    const js = rows('jails').slice().sort((a, b) => num(b.cohort_bookings) - num(a.cohort_bookings)); if (!js.length) return;
    const W = el.clientWidth || 800, sm = W < 560, by = d3.group(data, (r) => r.jail), hh = js.map((j) => Math.max(sm ? 20 : 24, Math.min(sm ? 90 : 112, Math.sqrt(num(j.cohort_bookings)) * (sm ? 1 : 1.24)))), gap = sm ? 16 : 7, mt = 4, mb = 30, ml = sm ? 0 : 128, mr = 10;
    const tops = []; let yy = mt; hh.forEach((h) => { if (sm) yy += 4; tops.push(yy + (sm ? 14 : 0)); yy += h + gap + (sm ? 4 : 0); }); const H = yy + mb;
    const x = d3.scaleLog([0.7, 5600], [ml, W - mr]), cv = document.createElement('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1); cv.width = W * dpr; cv.height = H * dpr; cv.style.cssText = `position:absolute;inset:0;width:${W}px;height:${H}px`; el.appendChild(cv); el.style.minHeight = H + 'px';
    const g = cv.getContext('2d'); g.scale(dpr, dpr); const col = {q: css(el, '--quick'), m: css(el, '--midlit'), l: css(el, '--long')}, sc = P().sCharge, rnd = ((s) => () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; })(42), r = sm ? 1 : 1.25;
    js.forEach((j, i) => {
      const L_ = by.get(j.jail) || [], h = hh[i], a = Math.max(0.62, Math.min(0.95, 1.2 - L_.length / 12000));
      ['m', 'l', 'q'].forEach((c) => { for (const lit of [0, 1]) { g.fillStyle = col[c]; g.globalAlpha = lit ? (sc ? 1 : a) : 0.09; for (const b of L_) { if (b.cls !== c || (sc ? is(b, sc) : true) !== !!lit) continue; const t = +b.hours, u = t <= 720 ? 1 : 24, px = t === 1 ? x(0.72) + rnd() * (x(1) - x(0.72)) : x(t - rnd() * u), py = tops[i] + rnd() * h; g.beginPath(); g.arc(px, py, sc && lit ? r * 1.35 : r, 0, 6.3); g.fill(); } } });
    });
    const [, svg] = base(el, H, 'Every stay by jail and length'); svg.style('position', 'relative');
    svg.append('g').selectAll('line').data(lg).join('line').attr('x1', (d) => x(d[0])).attr('x2', (d) => x(d[0])).attr('y1', 0).attr('y2', H - mb).style('stroke', 'var(--ink)').attr('stroke-opacity', 0.09);
    svg.append('g').selectAll('text').data(sm ? lg.filter((d) => [1, 24, 168, 4800].includes(d[0])) : lg).join('text').attr('x', (d) => x(d[0])).attr('y', H - 8).attr('text-anchor', (d) => (d[0] === 1 && sm ? 'start' : d[0] === 4800 ? 'end' : 'middle')).text((d) => d[1]);
    const row = svg.append('g').selectAll('g').data(js).join('g').style('cursor', 'pointer').on('click', (ev, j) => pick(j.jail));
    row.append('rect').attr('x', 0).attr('width', W).attr('y', (j, i) => tops[i] - gap / 2).attr('height', (j, i) => hh[i] + gap).style('fill', 'transparent');
    row.append('text').attr('class', (j) => (j.jail === cur() ? 'n on' : 'n')).attr('x', sm ? 0 : ml - 12).attr('y', (j, i) => (sm ? tops[i] - 4 : tops[i] + hh[i] / 2)).attr('dy', sm ? 0 : '.35em').attr('text-anchor', sm ? 'start' : 'end').text((j) => short(j.jail));
    row.append('line').attr('x1', (j) => x(num(j.median_hours))).attr('x2', (j) => x(num(j.median_hours))).attr('y1', (j, i) => tops[i] - 1).attr('y2', (j, i) => tops[i] + hh[i] + 1).style('stroke', 'var(--ground)').attr('stroke-width', 8);
    row.append('line').attr('x1', (j) => x(num(j.median_hours))).attr('x2', (j) => x(num(j.median_hours))).attr('y1', (j, i) => tops[i] - 1).attr('y2', (j, i) => tops[i] + hh[i] + 1).style('stroke', 'var(--ink)').attr('stroke-width', 2.5);
    const tip = tipper(el), word = (h) => (h < 48 ? Math.round(h) + ' h' : Math.round(h / 24) + ' days');
    row.on('mousemove', (ev, j) => { const h = x.invert(d3.pointer(ev, svg.node())[0]), lo = h / 1.25, hi = h * 1.25, L_ = (by.get(j.jail) || []).filter((b) => !sc || is(b, sc)), n = L_.filter((b) => +b.hours > lo && +b.hours <= hi).length; tip.show(ev, j.jail, [`${fI(n)} of ${fI(L_.length)} stays ran ${word(lo)} to ${word(hi)}`, `Median ${j.median_hours} h`]); }).on('mouseleave', tip.hide);
  });

  // ---------- what if
  draw('beds', 'whatif', () => [wkey(cur())], (el, data) => {
    const r = data.find((x) => x.key === wkey(cur())); if (!r) { el.style.minHeight = '0'; return; }
    const n = num(r.beds_now), out = Math.round(num(r.beds_emptied)), W = el.clientWidth, s = Math.max(6, Math.min(26, Math.floor(Math.sqrt(W * 300 / n)))), c = Math.floor(W / s), H = Math.ceil(n / c) * s;
    el.style.minHeight = H + 'px'; const [, svg] = base(el, H, `${out} of ${n} beds empty`);
    svg.selectAll('rect').data(d3.range(n)).join('rect').attr('x', (i) => (i % c) * s + 0.5).attr('y', (i) => Math.floor(i / c) * s + 0.5).attr('width', s - 2).attr('height', s - 2).attr('rx', 1).style('fill', (i) => (i < n - out ? M : 'transparent')).style('stroke', (i) => (i < n - out ? 'none' : HI)).attr('stroke-width', 1.2);
  });
  draw('wbars', 'whatif', () => [wkey(cur())], (el, data) => {
    const k = wkey('').slice(0), d = data.filter((r) => r.key.endsWith(k) && r.jail !== 'All jails' && num(r.beds_now) >= 10 && num(r.pct_emptied) > 0).sort((a, b) => num(b.pct_emptied) - num(a.pct_emptied)), rh = 27, H = d.length * rh; el.style.minHeight = '0'; if (!d.length) return; const [W, svg] = base(el, H, 'Share of beds emptied by jail'); el.style.minHeight = H + 'px';
    const ml = width(svg, d.map((r) => short(r.jail)), 'n') + 12, x = d3.scaleLinear([0, Math.max(20, d3.max(d, (r) => num(r.pct_emptied)))], [ml, W - 130]), g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r, i) => `translate(0,${i * rh})`).style('cursor', 'pointer').on('click', (ev, r) => pick(r.jail));
    g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent');
    g.append('text').attr('class', (r) => (r.jail === cur() ? 'n on' : 'n')).attr('x', ml - 12).attr('y', rh / 2).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => short(r.jail));
    g.append('rect').attr('x', ml).attr('y', 6).attr('height', rh - 12).attr('width', (r) => Math.max(1.5, x(num(r.pct_emptied)) - ml)).style('fill', (r) => (r.jail === cur() ? HI : M));
    g.append('text').attr('class', 'v').attr('x', (r) => x(num(r.pct_emptied)) + 9).attr('y', rh / 2).attr('dy', '.35em').text((r) => r1(r.pct_emptied) + '%').append('tspan').attr('class', 'lo').attr('dx', 8).text((r) => `${r1(r.beds_emptied)} beds`);
  });
  const r1 = (v) => { const n = num(v); return n >= 10 ? fI(Math.round(n)) : String(Math.round(n * 10) / 10); };

  // ---------- replay
  draw('blocks', 'replay', () => [day], (el, data) => {
    if (!el._m || el._m.src !== data) { const by = d3.group(data, (r) => r.jail); el._m = {src: data, days: days(), js: [...by].map(([jail, v]) => ({jail, max: d3.max(v, (r) => num(r.people)), at: new Map(v.map((r) => [r.day, r]))})).sort((a, b) => b.max - a.max)}; }
    const m = el._m, W = el.clientWidth || 800, sm = W < 560, s = sm ? 6 : Math.min(9, Math.max(6, W / 132)), gx = sm ? 14 : 26, lh = 40; let x = 0, y = 0, rowH = 0; const pos = [], cx = document.createElement('canvas').getContext('2d'); cx.font = `650 ${sm ? 13 : 14.5}px "WJ Text",Inter,sans-serif`;
    m.js.forEach((j) => { const nm = short(j.jail), c = Math.max(3, Math.round(Math.sqrt(j.max * 1.35))), cc = Math.min(c, Math.floor(W / s)), w = Math.max(cc * s, cx.measureText(nm).width + 2), h = Math.ceil(j.max / cc) * s; if (x > 0 && x + w > W) { x = 0; y += rowH + 22; rowH = 0; } pos.push({j, nm, x, y, c: cc, h}); x += w + gx; rowH = Math.max(rowH, h + lh); });
    const H = y + rowH; el.style.minHeight = H + 'px'; const cv = document.createElement('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1); cv.width = W * dpr; cv.height = H * dpr; cv.style.cssText = `display:block;width:${W}px;height:${H}px`; cv.setAttribute('role', 'img'); el.appendChild(cv);
    const g = cv.getContext('2d'); g.scale(dpr, dpr); const C = {q: css(el, '--quick'), m: css(el, '--mid'), l: css(el, '--long'), e: css(el, '--grid'), ink: css(el, '--ink'), soft: css(el, '--soft')}, d = m.days[day]; let tot = 0;
    pos.forEach((p) => { const r = p.j.at.get(d), l = r ? num(r.over_30d) : 0, mi = r ? num(r.to_30d) : 0, n = r ? num(r.people) : 0; tot += n; g.textBaseline = 'top'; g.fillStyle = r ? C.ink : C.soft; g.font = cx.font; g.fillText(p.nm, p.x, p.y); g.font = '13px "WJ Text",sans-serif'; g.fillStyle = C.soft; g.fillText(r ? fI(n) : 'no data', p.x, p.y + 20);
      for (let i = 0; i < p.j.max; i++) { g.fillStyle = i < l ? C.l : i < l + mi ? C.m : i < n ? C.q : C.e; g.fillRect(p.x + (i % p.c) * s, p.y + lh + Math.floor(i / p.c) * s, s - 1.5, s - 1.5); } });
    cv.setAttribute('aria-label', `${fI(tot)} people in the jails shown on ${d}`);
    const tip = tipper(el); cv.onmousemove = (ev) => { const [a, b] = d3.pointer(ev, el), p = pos.find((q) => a >= q.x && a <= q.x + q.c * s && b >= q.y && b <= q.y + q.h + lh), r = p && p.j.at.get(d); if (!r) { tip.hide(); return; } tip.show(ev, p.j.jail, [`${fI(num(r.people))} people`, [Q, `${fI(num(r.under_3d))} under 3 days so far`], [M, `${fI(num(r.to_30d))} from 3 to 30 days`], [L, `${fI(num(r.over_30d))} over 30 days`]]); }; cv.onmouseleave = tip.hide;
  });

  // ---------- one jail
  draw('stayChart', 'stays', () => [cur()], (el, data) => {
    const d = data.filter((r) => r.jail === cur()).sort((a, b) => num(a.order) - num(b.order)); if (!d.length) return;
    const H = 330, [W, svg] = base(el, H, 'Share of bookings above and of jail time below, by stay length'), mt = 22, mb = 22, gap = 28, x = d3.scaleBand(d.map((r) => r.stay_length), [2, W - 2]).paddingInner(0.12), px = (H - mt - mb - gap) / (d3.max(d, (r) => num(r.bookings_pct)) + d3.max(d, (r) => num(r.bed_days_pct))), y0 = mt + d3.max(d, (r) => num(r.bookings_pct)) * px, y1 = y0 + gap, col = (r) => (num(r.order) < 5 ? Q : M), sm = W < 460, fs = sm ? '11px' : null, pc = (v) => (v >= 10 || sm ? Math.round(v) : v) + '%', bw = x.bandwidth();
    const g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r) => `translate(${x(r.stay_length)},0)`);
    g.append('rect').attr('width', bw).attr('y', (r) => y0 - num(r.bookings_pct) * px).attr('height', (r) => Math.max(1, num(r.bookings_pct) * px)).style('fill', col);
    g.append('rect').attr('width', bw).attr('y', y1).attr('height', (r) => Math.max(1, num(r.bed_days_pct) * px)).style('fill', col).attr('fill-opacity', 0.75);
    g.append('text').attr('class', 'n').attr('x', bw / 2).attr('y', y0 + gap / 2).attr('dy', '.35em').attr('text-anchor', 'middle').style('font-size', sm ? '10.5px' : null).text((r) => r.stay_length);
    g.append('text').attr('class', 'v').attr('x', bw / 2).attr('y', (r) => y0 - num(r.bookings_pct) * px - 7).attr('text-anchor', 'middle').style('font-size', fs).text((r) => pc(num(r.bookings_pct)));
    g.append('text').attr('x', bw / 2).attr('y', (r) => y1 + num(r.bed_days_pct) * px + 16).attr('text-anchor', 'middle').style('font-size', fs).text((r) => pc(num(r.bed_days_pct)));
    const tip = tipper(el); g.append('rect').attr('width', bw).attr('height', H).style('fill', 'transparent').on('mousemove', (ev, r) => tip.show(ev, r.stay_length, [`Bookings: ${r.bookings_pct}%`, `Jail time: ${r.bed_days_pct}%`])).on('mouseleave', tip.hide);
  });
  draw('twinChart', 'curves', () => [cur(), rows('twins').length], (el, data) => {
    const by = d3.group(data, (r) => r.jail), t = (rows('twins').find((r) => r.jail === cur() && num(r.rank) === 1) || {}).twin; if (!by.has(cur()) || !t) return;
    const H = 280, [W, svg] = base(el, H, 'Share still in by days since booking'), ml = 48, mb = 28, x = d3.scaleSqrt([0, 30], [ml, W - 8]), y = d3.scaleLinear([0, 100], [H - mb, 8]), ln = d3.line((r) => x(num(r.days)), (r) => y(num(r.still_in)));
    svg.append('g').selectAll('line').data([0, 50, 100]).join('line').attr('x1', ml).attr('x2', W - 8).attr('y1', y).attr('y2', y).style('stroke', 'var(--grid)'); svg.append('g').selectAll('text').data([0, 50, 100]).join('text').attr('x', ml - 8).attr('y', y).attr('dy', '.35em').attr('text-anchor', 'end').text((d) => d + '%');
    svg.append('g').selectAll('text').data([1, 3, 7, 14, 30]).join('text').attr('x', x).attr('y', H - 6).attr('text-anchor', (d) => (d === 30 ? 'end' : 'middle')).text((d) => d + (d === 1 ? ' day' : W < 420 ? '' : ' days'));
    [...by].filter(([j]) => j !== cur() && j !== t).forEach(([, v]) => svg.append('path').attr('d', ln(v)).style('fill', 'none').style('stroke', M).attr('stroke-opacity', 0.55));
    svg.append('path').attr('d', ln(by.get(t))).style('fill', 'none').style('stroke', 'var(--quick)').attr('stroke-width', 2.5); svg.append('path').attr('d', ln(by.get(cur()))).style('fill', 'none').style('stroke', HI).attr('stroke-width', 2.5);
    const tip = tipper(el); svg.append('rect').attr('width', W).attr('height', H).style('fill', 'transparent').on('mousemove', (ev) => { const d = Math.max(0, Math.min(30, Math.round(x.invert(d3.pointer(ev, svg.node())[0])))), v = (j) => by.get(j)[d].still_in; tip.show(ev, d === 1 ? 'After 1 day' : `After ${d} days`, [[HI, `${short(cur())}: ${v(cur())}%`], ['var(--quick)', `${short(t)}: ${v(t)}%`]]); }).on('mouseleave', tip.hide);
  });
  const fill = (id, cols) => (tb) => { tb.replaceChildren(...rows(id).filter((r) => r.jail === cur()).sort((a, b) => num(b.bookings) - num(a.bookings)).map((r) => { const tr = document.createElement('tr'); tr.dataset.key = r.key; cols.forEach((k) => { const td = document.createElement('td'), v = r[k]; td.textContent = v === null || v === undefined || v === '' ? 'too few' : isNaN(num(v)) ? v : k === 'bookings' ? fI(num(v)) : num(v).toFixed(1); tr.appendChild(td); }); return tr; })); };
  dash.draw('chBody', fill('charges', ['category', 'bookings', 'pct_of_bookings', 'median_hours'])); dash.draw('agBody', fill('agencies', ['agency', 'bookings', 'median_hours'])); dash.draw('dmBody', fill('demographics', ['group', 'bookings', 'pct', 'median_hours']));
  draw('hourChart', 'hours', () => [cur()], (el, data) => {
    const d = data.filter((r) => r.jail === cur()).sort((a, b) => num(a.hour) - num(b.hour)); if (!d.length) return;
    const H = 230, [W, svg] = base(el, H, 'Bookings by hour of day'), ml = 40, mb = 26, x = d3.scaleBand(d.map((r) => num(r.hour)), [ml, W - 2]).padding(0.14), y = d3.scaleLinear([0, d3.max(d, (r) => num(r.bookings))], [H - mb, 8]).nice(), tk = y.ticks(4).filter(Number.isInteger);
    svg.append('g').selectAll('line').data(tk).join('line').attr('x1', ml).attr('x2', W).attr('y1', y).attr('y2', y).style('stroke', 'var(--grid)'); svg.append('g').selectAll('text').data(tk).join('text').attr('x', ml - 8).attr('y', y).attr('dy', '.35em').attr('text-anchor', 'end').text(fI);
    svg.append('g').selectAll('text').data(d3.range(0, 24, W < 420 ? 6 : 3)).join('text').attr('x', (h) => x(h) + x.bandwidth() / 2).attr('y', H - 6).attr('text-anchor', 'middle').text(hl);
    const tip = tipper(el); svg.append('g').selectAll('rect').data(d).join('rect').attr('x', (r) => x(num(r.hour))).attr('width', x.bandwidth()).attr('y', (r) => y(num(r.bookings))).attr('height', (r) => y(0) - y(num(r.bookings))).style('fill', M).on('mousemove', (ev, r) => tip.show(ev, hl(num(r.hour)) + ' hour', [fI(num(r.bookings)) + ' bookings'])).on('mouseleave', tip.hide);
  });

  // ---------- head to head
  draw('vsRows', 'versus', () => [cur(), other()], (el, data) => {
    const d = data.filter((r) => r.jail === cur() && r.other === other()).sort((a, b) => num(a.order) - num(b.order)); if (!d.length) return;
    const W0 = el.clientWidth, sm = W0 < 720, rh = sm ? 92 : 62, H = d.length * rh + 4, [W, svg] = base(el, H, 'Two jails on each measure, with likely ranges'); el.style.minHeight = H + 'px';
    const VD = {real: 'Real gap', maybe: 'Probably real', noise: 'Could be chance'}, ml = sm ? 6 : width(svg, d.map((r) => r.measure), 'n') + 28, mr = sm ? 8 : 150, tip = tipper(el);
    const un = (r, v) => f1(v) + (r.unit === '%' ? '%' : ' h');
    d.forEach((r, i) => {
      const g = svg.append('g').attr('transform', `translate(0,${i * rh})`), mx = r.unit === '%' ? 100 : Math.max(num(r.here_hi), num(r.there_hi)) * 1.15, x = d3.scaleLinear([0, mx], [ml, W - mr]), cy = sm ? 58 : rh / 2;
      g.append('line').attr('x1', 0).attr('x2', W).attr('y1', rh).attr('y2', rh).style('stroke', 'var(--grid)');
      g.append('text').attr('class', 'n').attr('x', 0).attr('y', sm ? 22 : cy).attr('dy', sm ? 0 : '.35em').text(r.measure);
      g.append('text').attr('class', 'vd ' + r.verdict).attr('x', W).attr('y', sm ? 82 : cy).attr('dy', sm ? 0 : '.35em').attr('text-anchor', 'end').text(VD[r.verdict]);
      g.append('line').attr('x1', ml).attr('x2', W - mr).attr('y1', cy).attr('y2', cy).style('stroke', 'var(--grid)').attr('stroke-width', 2);
      const pt = [['here', HI, -8, num(r.here)], ['there', 'var(--quick)', 8, num(r.there)]];
      pt.forEach(([k, c, dy, v]) => { g.append('line').attr('x1', x(num(r[k + '_lo']))).attr('x2', x(num(r[k + '_hi']))).attr('y1', cy + dy).attr('y2', cy + dy).style('stroke', c).attr('stroke-opacity', 0.55).attr('stroke-width', 5); g.append('circle').attr('cx', x(v)).attr('cy', cy + dy).attr('r', 5.5).style('fill', c); const e = x(num(r[k + '_hi'])) + 11, right = e + 56 > W - mr + (sm ? 0 : 20); g.append('text').attr('class', 'v').attr('x', right ? x(num(r[k + '_lo'])) - 9 : e).attr('text-anchor', right ? 'end' : 'start').attr('y', cy + dy).attr('dy', '.35em').text(un(r, v)); });
      g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent').on('mousemove', (ev) => tip.show(ev, r.measure, [[HI, `${short(r.jail)}: ${un(r, r.here)}, likely ${un(r, r.here_lo)} to ${un(r, r.here_hi)}`], ['var(--quick)', `${short(r.other)}: ${un(r, r.there)}, likely ${un(r, r.there_lo)} to ${un(r, r.there_hi)}`]])).on('mouseleave', tip.hide);
    });
  });

  // ---------- all jails
  dash.draw('cmpBody', (tb) => {
    const V = (r) => (sort.k === 'jail' ? r.jail : num(r[sort.k]));
    tb.replaceChildren(...rows('jails').slice().sort((a, b) => d3.ascending(V(a), V(b)) * sort.d).map((r) => {
      const tr = document.createElement('tr'); tr.className = 'pick' + (r.jail === cur() ? ' on' : ''); tr.dataset.key = r.jail;
      ['jail', 'cohort_bookings', 'median_hours', 'pct_24h', 'pct_72h', 'short_beddays_pct', 'top10_beddays_pct', 'pct_over_30d'].forEach((k) => { const td = document.createElement('td'), v = r[k]; td.textContent = k === 'jail' ? v : k === 'cohort_bookings' ? fI(num(v)) : (r.rough && ['median_hours', 'pct_24h', 'pct_72h'].includes(k) ? '~' : '') + num(v).toFixed(1); if (k === 'pct_72h' || k === 'top10_beddays_pct') { td.className = 'bar'; td.style.setProperty('--v', num(v) / 100); td.style.setProperty('--c', k === 'pct_72h' ? Q : L); } tr.appendChild(td); });
      tr.onclick = () => { pick(r.jail); all('#jail').forEach((e) => e.scrollIntoView({behavior: 'smooth'})); }; return tr;
    }));
  });

  // ---------- feeds
  draw('heart', 'heartbeat', () => [cur()], (el, data) => {
    const by = d3.group(data, (r) => r.jail), js = [...by.keys()].sort(), W0 = el.clientWidth, sm = W0 < 560, rh = sm ? 30 : 21, H = js.length * rh + 24, [W, svg] = base(el, H, 'New bookings by day and jail'); el.style.minHeight = H + 'px';
    const ml = sm ? 0 : width(svg, js.map(short), 'n') + 12, T = (d) => new Date(d + 'T12:00'), x = d3.scaleTime([new Date(2026, 1, 5), new Date(2026, 11, 23)], [ml, W]), w = (W - ml) / 321, dy = sm ? 15 : 3, h = sm ? 12 : rh - 6;
    svg.append('g').selectAll('text').data(d3.timeMonth.range(new Date(2026, 1, 1), new Date(2026, 11, 31), sm ? 2 : 1).slice(1)).join('text').attr('x', (d) => x(d)).attr('y', H - 5).text(d3.timeFormat('%b'));
    const g = svg.append('g').selectAll('g').data(js).join('g').attr('transform', (j, i) => `translate(0,${i * rh})`).style('cursor', 'pointer').on('click', (ev, j) => { if (rows('jails').some((r) => r.jail === j)) pick(j); });
    g.append('text').attr('class', (j) => (j === cur() ? 'n on' : 'n')).attr('x', sm ? 0 : ml - 12).attr('y', sm ? 11 : rh / 2).attr('dy', sm ? 0 : '.35em').attr('text-anchor', sm ? 'start' : 'end').text(short);
    g.selectAll('rect').data((j) => by.get(j)).join('rect').attr('x', (r) => x(T(r.day)) - w / 2).attr('y', dy).attr('width', Math.max(0.8, w - 0.5)).attr('height', h).style('fill', (r) => (r.state === 'gap' ? HI : r.state === 'late' ? 'transparent' : r.state === 'quiet' ? 'var(--grid)' : 'var(--midlit)')).style('stroke', (r) => (r.state === 'late' ? HI : 'none')).attr('stroke-width', 0.7).attr('fill-opacity', (r) => (r.state === 'ok' ? 0.35 + 0.43 * num(r.vs_normal) : 1));
    const tip = tipper(el), S = {gap: 'Feed went quiet, bookings lost', late: 'Feed went quiet, filled in later', quiet: 'None that day'}; g.selectAll('rect').on('mousemove', (ev, r) => tip.show(ev, r.jail, [d3.timeFormat('%b %-d')(T(r.day)), S[r.state] || fI(num(r.new_records)) + ' new bookings'])).on('mouseleave', tip.hide);
  });
  dash.draw('reportCard', (el) => {
    const d = rows('checks'); el.replaceChildren(); if (!d.length) return;
    const cks = [...new Set(d.map((r) => r.check))], by = new Map(d.map((r) => [r.jail + '|' + r.check, r])), t = document.createElement('table'), hr = document.createElement('tr'), th = document.createElement('thead'), tb = document.createElement('tbody'); t.className = 'marks';
    ['Jail', ...cks].forEach((h) => { const e = document.createElement('th'); e.textContent = h; hr.appendChild(e); }); th.appendChild(hr);
    [...new Set(d.map((r) => r.jail))].sort().forEach((j) => { const tr = document.createElement('tr'); tr.className = 'pick' + (j === cur() ? ' on' : ''); tr.onclick = () => { if (rows('jails').some((r) => r.jail === j)) pick(j); }; const a = document.createElement('td'); a.textContent = j; tr.appendChild(a); cks.forEach((c) => { const td = document.createElement('td'), r = by.get(j + '|' + c); if (r) { const s = document.createElement('span'); s.className = 'mark ' + r.grade; s.setAttribute('role', 'img'); s.setAttribute('aria-label', ({pass: 'Fine', warn: 'Be careful', fail: 'Problem'})[r.grade] + ': ' + r.value); s.title = r.value + '. ' + r.note; td.appendChild(s); } tr.appendChild(td); }); tb.appendChild(tr); });
    t.append(th, tb); el.appendChild(t);
  });
  dash.draw('jailChecks', (el) => { el.replaceChildren(...rows('checks').filter((r) => r.jail === cur()).map((r) => { const d = document.createElement('div'); d.className = 'crow'; const s = document.createElement('span'); s.className = 'mark ' + r.grade; const t = document.createElement('div'), b = document.createElement('b'), v = document.createElement('span'), n = document.createElement('div'); b.textContent = r.check + ': '; v.textContent = r.value; n.className = 'muted'; n.textContent = r.note; t.append(b, v, n); d.append(s, t); return d; })); });
})();
