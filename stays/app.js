(function () {
  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const fI = d3.format(','), f1 = (v) => (Number.isInteger(+v) ? fI(+v) : d3.format(',.1f')(+v));
  const Q = 'var(--quick)', HI = 'var(--hi)', M = 'var(--mid)', L = 'var(--long)';
  const all = (s) => document.querySelectorAll('.wj ' + s);
  const esc = (s) => String(s).replace(/[%&=]/g, encodeURIComponent);
  const P = () => dash.params();
  // the DOC switch: tables with a view column hold both versions, and the stays file marks each DOC booking
  const view = () => (P().doc === 'out' ? 'nodoc' : 'all');
  const seen = (d) => { const v = view(); if (!d.length) return d; if (d[0].view) return d.filter((r) => r.view === v); return v === 'nodoc' && 'cls2' in d[0] ? d.filter((r) => num(r.doc) !== 1).map((r) => ({...r, cls: r.cls2})) : d; };
  const rows = (id) => { const d = dash.data(id); return d.status === 'ok' && d.data ? seen(d.data) : []; };
  const cur = () => P().jail || (rows('jails').some((r) => r.jail === 'Pierce') ? 'Pierce' : (rows('jails')[0] || {}).jail);
  const other = () => { const o = P().vs, c = cur(); if (o && o !== c) return o; return c === 'King · SCORE' ? 'Pierce' : 'King · SCORE'; };
  const short = (j) => String(j).replace('King · ', '').replace(' (county jail)', '');
  const hl = (h) => (h === 0 ? '12a' : h < 12 ? h + 'a' : h === 12 ? '12p' : (h - 12) + 'p');
  const css = (el, v) => getComputedStyle(el).getPropertyValue(v).trim();
  // redraw only when something this drawing uses has changed
  const draw = (name, id, deps, fn) => dash.draw(name, (el) => {
    const d = dash.data(id);
    if (d.status !== 'ok') { el._k = null; el.replaceChildren(); if (d.status === 'error') { const m = document.createElement('div'); m.className = 'fail-msg'; m.textContent = 'Failed to load'; el.appendChild(m); } return; }
    const k = JSON.stringify([el.clientWidth, d.data.length, view(), ...deps(el)]);
    if (el._k === k && el.firstChild) return;
    el._k = k; el.replaceChildren(); fn(el, seen(d.data));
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
    fn: (every) => { const v = dash.params().doc === 'out' ? 'nodoc' : 'all', jails = every.filter((j) => j.view === v); return [{jails: jails.length, most: jails.filter((j) => Number(j.pct_72h) > 50).length, top10_lo: d3.min(jails, (j) => Number(j.top10_beddays_pct)), top10_hi: d3.max(jails, (j) => Number(j.top10_beddays_pct))}]; }});
  dash.calc('total', {title: 'Number of stays', description: 'Rows in the stays file, without DOC holds when they are switched off.', inputs: ['bookings'], fn: (bookings) => [{stays: dash.params().doc === 'out' ? bookings.filter((b) => Number(b.doc) !== 1).length : bookings.length}]});
  dash.calc('odds', {title: 'Odds of still being in', description: 'Share of matching past bookings still in after each length of time, with a 95% range (Wilson), and the same share for every booking in the same place.', inputs: ['bookings'],
    fn: (bookings) => {
      const p = dash.params(), jail = p.jail || 'Pierce';
      const kept = p.doc === 'out' ? bookings.filter((b) => Number(b.doc) !== 1) : bookings, place = p.oScope === 'all' ? kept : kept.filter((b) => b.jail === jail);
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
    fn: (versus) => { const p = dash.params(), a = p.jail || 'Pierce', o = p.vs && p.vs !== a ? p.vs : (a === 'King · SCORE' ? 'Pierce' : 'King · SCORE'), v = versus.filter((r) => r.jail === a && r.other === o && r.view === (p.doc === 'out' ? 'nodoc' : 'all')); return [{real: v.filter((r) => r.verdict === 'real').length, all: v.length}]; }});

  dash.calc('spread', {title: 'Fastest and slowest jail for one charge', description: 'Among jails with exact booking times and 30 or more matching bookings: the shortest and longest middle stay, and how many times longer. Jails with rough times are left out.', inputs: ['lines'],
    fn: (lines) => {
      const p = dash.params(), c = p.cCharge || 'DUI', w = p.cWin || 'any', m = p.cMix || 'alone', nm = (j) => String(j).replace('King · ', '').replace(' (county jail)', '');
      const all = lines.filter((r) => r.charge === c && r.window === w && r.mix === m && r.median_hours !== null && r.median_hours !== ''), ok = all.filter((r) => !r.rough && Number(r.bookings) >= 30).sort((a, b) => a.median_hours - b.median_hours), f = ok[0], s = ok[ok.length - 1];
      const say = (h) => { h = Number(h); return h >= 720 ? 'more than 30 days' : h < 72 ? (h < 10 ? Math.round(h * 10) / 10 : Math.round(h)) + ' hours' : (h < 240 ? Math.round(h / 2.4) / 10 : Math.round(h / 24)) + ' days'; };
      const t = ok.length > 1 ? s.median_hours / f.median_hours : 0;
      return [{shown: ok.length, left_out: 20 - all.length, fast: f ? nm(f.jail) : '', fast_stay: f ? say(f.median_hours) : '', slow: s ? nm(s.jail) : '', slow_stay: s ? say(s.median_hours) : '', times: t ? (t >= 10 ? Math.round(t) : Math.round(t * 10) / 10) : null}];
    }});

  dash.calc('reviewed', {title: 'Death reviews posted, by jail', description: 'Number of separate reviews the state has posted for each tracked jail, and the date of the newest.', inputs: ['reviews'],
    fn: (reviews) => d3.rollups(reviews, (v) => ({n: v.length, last: d3.greatest(v, (r) => r.day).posted}), (r) => r.jail).map(([jail, x]) => ({jail, reviews: x.n, newest: x.last})).sort((a, b) => (a.jail < b.jail ? -1 : 1))});
  dash.calc('reviewsum', {title: 'Death reviews posted, all tracked jails', description: 'Separate reviews, and how many tracked jails have at least one.', inputs: ['reviews'], fn: (reviews) => [{reviews: reviews.length, jails: new Set(reviews.map((r) => r.jail)).size}]});

  // ---------- controls
  const COURT = [0, 14, 7, 3, 2, 1], BAIL = [0, 500, 1000, 2500, 5000];
  const rule = () => ({c: num(P().wCourt ?? 3), b: num(P().wBail ?? 0), w: P().wWeek === '1' ? 1 : 0});
  const wkey = (j) => { const r = rule(); return `${j}|${COURT[r.c]}|${BAIL[r.b]}|${r.w}`; };
  const at = () => num(P().oAt ?? 16);
  all('select[data-p]').forEach((s) => { s.onchange = () => dash.setParams({[s.dataset.p]: s.value || null}); });
  all('input[data-doc]').forEach((r) => { r.onchange = () => dash.setParams({doc: r.checked ? 'out' : null}); });
  all('#oAt').forEach((r) => { r.oninput = () => dash.setParams({oAt: r.value}); });
  all('input[data-w]').forEach((r) => { r.oninput = () => dash.setParams(r.dataset.w === 'court' ? {wCourt: r.value} : r.dataset.w === 'bail' ? {wBail: r.value} : {wWeek: r.checked ? '1' : null}); });
  all('[data-go]').forEach((b) => { b.onclick = () => { all('#' + b.dataset.go + ' details.fold').forEach((d, i) => { if (!i) d.open = true; }); all('#' + b.dataset.go).forEach((e) => e.scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'})); dash.setLink(b.dataset.go); }; });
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
    const off = view() === 'nodoc'; all('input[data-doc]').forEach((r) => { r.checked = off; }); all('[data-docoff]').forEach((e) => { e.hidden = !off; });
    const inD = rows('docnow').some((x) => x.jail === c); all('[data-docnow]').forEach((e) => { e.hidden = (e.dataset.docnow === 'ok') !== inD; });
    const lenD = rows('docfacts').some((x) => x.jail === c); all('[data-doclen]').forEach((e) => { e.hidden = (e.dataset.doclen === 'ok') !== lenD; });
    if (j) { const has = num(j.doc_pct) > 0; all('[data-docjail]').forEach((e) => { e.hidden = (e.dataset.docjail === 'ok') !== has; }); }
    all('input[data-w]').forEach((r) => { const v = rule(); if (r.type === 'checkbox') r.checked = !!v.w; else r.value = r.dataset.w === 'court' ? v.c : v.b; });
    if (o) { const n = num(o.bookings), nt = j && j.rough && P().oBlock && P().oScope !== 'all' && n < 20; const st = nt ? 'notime' : n < 20 ? 'few' : 'ok'; all('[data-odds]').forEach((e) => { e.hidden = e.dataset.odds !== st; }); }
    const lv = rows('levers').find((r) => r.jail === c);
    if (rows('levers').length) { all('[data-wi]').forEach((e) => { e.hidden = (e.dataset.wi === 'ok') !== !!lv; }); all('[data-lever]').forEach((e) => { e.hidden = !lv || num(lv[e.dataset.lever]) === 1; }); }
    const sp = rows('spread')[0];
    if (sp && rows('lines').length) { const ok = num(sp.shown) > 1, want = !ok ? 'few' : num(sp.times) < 1.25 ? 'even' : 'ok'; all('[data-sp]').forEach((e) => { e.hidden = e.dataset.sp !== want; }); all('[data-spleft]').forEach((e) => { e.hidden = num(sp.left_out) < 1; }); all('[data-kent]').forEach((e) => { e.hidden = sp.slow !== 'Kent' || !ok; }); }
    if (rows('bail').length) { const has = rows('bail').filter((r) => r.jail === c).length > 1; all('[data-bailjail]').forEach((e) => { e.hidden = !has; }); all('[data-nobail]').forEach((e) => { e.hidden = has; }); }
    if (rows('flow').length) { const has = rows('flow').some((r) => r.jail === c); all('[data-norows="flow"]').forEach((e) => { e.hidden = has; }); all('[data-rows="flow"]').forEach((e) => { e.hidden = !has; }); }
    const ck = rows('clocks').find((r) => r.jail === c);
    if (rows('clocks').length) { ['in', 'out'].forEach((k) => { const has = !!ck && num(ck[k + '_n']) > 0; all(`[data-door="${k}"]`).forEach((e) => { e.hidden = !has; }); all(`[data-nodoor="${k}"]`).forEach((e) => { e.hidden = has; }); }); all('[data-rounded]').forEach((e) => { e.hidden = !(ck && num(ck.out_rounded_pct) >= 20); }); }
    const mv = rows('movesum').find((r) => r.jail === c);
    if (rows('movesum').length) { const has = !!mv && num(mv.moved) > 0; all('[data-mv]').forEach((e) => { e.hidden = (e.dataset.mv === 'ok') !== has; }); all('[data-mvtrip]').forEach((e) => { e.hidden = !(mv && num(mv.stay_here) > 0); }); }
    if (j) all('[data-has]').forEach((e) => { e.hidden = j[e.dataset.has] === null || j[e.dataset.has] === ''; });
    if (dash.data('demographics').status === 'ok' && dash.data('racecounty').status === 'ok') { const rec = rows('demographics').some((r) => r.jail === c && r.group_type === 'Race'), cmp = rows('racecounty').some((r) => r.jail === c), w = cmp ? '' : rec ? 'many' : 'none'; all('[data-norace]').forEach((e) => { e.hidden = e.dataset.norace !== w; }); }
    ['hours', 'agencies', 'demographics', 'racecounty'].forEach((id) => { if (dash.data(id).status === 'ok') { const has = rows(id).some((r) => r.jail === c); all(`[data-rows="${id}"]`).forEach((e) => { e.hidden = !has; }); } });
    if (rows('twins').length) { const has = rows('twins').some((r) => r.jail === c); all('[data-twin]').forEach((e) => { e.hidden = (e.dataset.twin === 'ok') !== has; }); }
    if (rows('versus').length) { const v = rows('versus').filter((r) => r.jail === c && r.other === other()); all('[data-vs]').forEach((e) => { e.hidden = (e.dataset.vs === 'ok') !== (v.length > 0); }); all('[data-vsmason]').forEach((e) => { e.hidden = c !== 'Mason' && other() !== 'Mason'; }); all('[data-vsclock]').forEach((e) => { e.hidden = !rows('jails').some((r) => r.rough && (r.jail === c || r.jail === other())); }); }
  });

  // ---------- words and numbers
  const put = (el, id, find, where) => { const r = rows(id).find(find); if (where) el.dataset.where = where; const v = r ? r[el.dataset.field] : null; el.textContent = v === null || v === undefined || v === '' ? (el.dataset.blank ? '' : '—') : isNaN(num(v)) ? String(v) : f1(v); };
  const jkey = () => 'key=' + esc((view() === 'nodoc' ? 'nodoc|' : '') + cur());
  dash.draw('s', (el) => put(el, el.dataset.source, () => true));
  dash.draw('v', (el) => put(el, 'tally', () => true));
  dash.draw('jn', (el) => put(el, 'jails', (r) => r.jail === cur(), jkey()));
  dash.draw('k', (el) => put(el, 'jails', (r) => r.jail === cur(), jkey()));
  dash.draw('o', (el) => { const r = rows('odds')[at()]; put(el, 'odds', (x, i) => i === at(), r ? 'hours=' + r.hours : ''); });
  dash.draw('w', (el) => { const k = wkey(el.dataset.scope === 'all' ? 'All jails' : cur()); put(el, 'whatif', (r) => r.key === k, 'key=' + esc(k)); });
  dash.draw('wl', (el) => { const r = rule(); el.textContent = el.dataset.w === 'court' ? (COURT[r.c] ? COURT[r.c] + (COURT[r.c] === 1 ? ' day' : ' days') : 'no limit') : (BAIL[r.b] ? '$' + fI(BAIL[r.b]) + ' or less' : 'off'); });
  dash.draw('rday', (el) => { const d = days()[day]; el.textContent = d ? d3.timeFormat('%a, %b %-d')(new Date(d + 'T12:00')) + ({'2026-10-31': ', Halloween', '2026-11-26': ', Thanksgiving'}[d] || '') : '—'; });
  dash.draw('tw', (el) => { const r = rows('twins').find((x) => x.jail === cur() && num(x.rank) === 1); put(el, 'twins', (x) => r && x.key === r.key, r ? 'key=' + esc(r.key) : ''); });
  dash.draw('jailPick', (sel) => { sel.replaceChildren(...rows('jails').map((r) => r.jail).sort().map((n) => new Option(n))); if (cur()) sel.value = cur(); sel.onchange = () => pick(sel.value); });
  dash.draw('vsPick', (sel) => { sel.replaceChildren(...[...new Set(rows('versus').map((r) => r.jail))].filter((j) => j !== cur()).sort().map((n) => new Option(n))); sel.value = other(); sel.onchange = () => dash.setParams({vs: sel.value}); });
  const dur = (h) => (h >= 720 ? Math.round(h / 24) + ' days' : h < 72 ? Math.round(h * (h < 10 ? 10 : 1)) / (h < 10 ? 10 : 1) + ' hours' : (h < 240 ? Math.round(h / 2.4) / 10 : Math.round(h / 24)) + ' days');
  const putDur = (el, id, find, where) => { put(el, id, find, where); if (el.dataset.dur) { const r = rows(id).find(find), v = r && r[el.dataset.field]; if (num(v) > 0) el.textContent = dur(num(v)); } };
  dash.draw('sp', (el) => put(el, 'spread', () => true));
  dash.draw('bf', (el) => put(el, 'bailfacts', () => true));
  dash.draw('mf', (el) => putDur(el, 'movefacts', () => true));
  dash.draw('mv', (el) => putDur(el, 'movesum', (r) => r.jail === cur(), 'jail=' + esc(cur())));
  const rcTop = () => rows('racecounty').filter((r) => r.jail === cur()).sort((m, n) => num(n.times) - num(m.times))[0] || {};
  dash.draw('rc', (el) => { const t = rcTop(); put(el, 'racecounty', (r) => r.key === t.key, 'key=' + esc(t.key || '')); });
  dash.draw('ck', (el) => put(el, 'clocks', (r) => r.jail === cur(), 'jail=' + esc(cur())));
  dash.draw('cCharge', (sel) => { const n = d3.rollup(rows('lines').filter((r) => r.mix === 'any' && r.window === 'any' && num(r.median_hours) > 0), (v) => v.length, (r) => r.charge); sel.replaceChildren(...[...n].filter(([, v]) => v >= 4).map(([c]) => c).sort().map((c) => new Option(c))); sel.value = P().cCharge || 'DUI'; sel.onchange = () => dash.setParams({cCharge: sel.value === 'DUI' ? null : sel.value}); });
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
    const g = cv.getContext('2d'); g.scale(dpr, dpr); const col = {q: css(el, '--quick'), m: css(el, '--midlit'), l: css(el, '--hi')}, sc = P().sCharge, rnd = ((s) => () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; })(42), r = sm ? 1 : 1.25;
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
    g.append('rect').attr('x', ml).attr('y', 6).attr('height', rh - 12).attr('width', (r) => Math.max(1.5, x(num(r.pct_emptied)) - ml)).style('fill', (r) => (r.jail === cur() ? L : M));
    g.append('text').attr('class', 'v').attr('x', (r) => x(num(r.pct_emptied)) + 9).attr('y', rh / 2).attr('dy', '.35em').text((r) => r1(r.pct_emptied) + '%').append('tspan').attr('class', 'lo').attr('dx', 8).text((r) => `${r1(r.beds_emptied)} beds`);
  });
  const r1 = (v) => { const n = num(v); return n >= 10 ? fI(Math.round(n)) : String(Math.round(n * 10) / 10); };

  // ---------- same charge, every jail
  const hs = (h) => (h >= 720 ? '30+ days' : h < 72 ? (h < 10 ? Math.round(h * 10) / 10 : Math.round(h)) + ' h' : (h < 240 ? Math.round(h / 2.4) / 10 : Math.round(h / 24)) + ' days');
  draw('lineRows', 'lines', () => [cur(), P().cCharge, P().cWin, P().cMix], (el, data) => {
    const c = P().cCharge || 'DUI', w = P().cWin || 'any', m = P().cMix || 'alone', d = data.filter((r) => r.charge === c && r.window === w && r.mix === m && num(r.median_hours) > 0).sort((a, b) => num(a.median_hours) - num(b.median_hours));
    el.style.minHeight = '0'; if (!d.length) return;
    const rh = 31, mt = 26, H = d.length * rh + mt + 4, [W, svg] = base(el, H, `Middle stay for ${c} by jail`), sm = W < 560; el.style.minHeight = H + 'px';
    const lab = (r) => (r.rough ? '~' : '') + hs(num(r.median_hours)), ml = width(svg, d.map((r) => short(r.jail)), 'n') + 14, mr = sm ? Math.ceil(width(svg, d.map(lab), 'v')) + 20 : 190, x = d3.scaleLog([0.8, 720], [ml, W - mr]).clamp(true), tk = [[1, '1 h'], [6, '6 h'], [24, '1 day'], [72, '3 days'], [168, '1 week'], [720, '30 days']].filter((t) => !sm || [1, 24, 720].includes(t[0]));
    svg.append('g').selectAll('line').data(tk).join('line').attr('x1', (t) => x(t[0])).attr('x2', (t) => x(t[0])).attr('y1', mt - 6).attr('y2', H).style('stroke', 'var(--grid)');
    svg.append('g').selectAll('text').data(tk).join('text').attr('x', (t) => x(t[0])).attr('y', 13).attr('text-anchor', 'middle').text((t) => t[1]);
    const tip = tipper(el), g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r, i) => `translate(0,${mt + i * rh})`).style('cursor', 'pointer').on('click', (ev, r) => pick(r.jail)), on = (r) => r.jail === cur(), col = (r) => (on(r) ? 'var(--ink)' : M), cy = rh / 2;
    g.append('rect').attr('width', W).attr('height', rh).style('fill', (r) => (on(r) ? 'var(--raised)' : 'transparent'));
    g.append('text').attr('class', (r) => (on(r) ? 'n on' : 'n')).attr('x', ml - 14).attr('y', cy).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => short(r.jail));
    g.append('line').attr('x1', (r) => x(num(r.low))).attr('x2', (r) => Math.max(x(num(r.low)) + 1, x(num(r.high)))).attr('y1', cy).attr('y2', cy).style('stroke', col).attr('stroke-width', 5).attr('stroke-opacity', 0.38).attr('stroke-linecap', 'round');
    g.append('circle').attr('cx', (r) => x(num(r.median_hours))).attr('cy', cy).attr('r', 6.5).style('fill', (r) => (r.rough ? 'var(--ground)' : col(r))).style('stroke', col).attr('stroke-width', 2.5);
    const t = g.append('text').attr('class', 'v').attr('x', W - mr + 16).attr('y', cy).attr('dy', '.35em').text(lab);
    if (!sm) g.append('text').attr('x', W).attr('y', cy).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => fI(num(r.bookings)) + ' bookings');
    g.on('mousemove', (ev, r) => tip.show(ev, r.jail, [`Middle stay ${r.rough ? 'about ' : ''}${hs(num(r.median_hours))}`, `Likely between ${hs(num(r.low))} and ${hs(num(r.high))}`, `${r.out_72h}% out within 72 hours`, `${fI(num(r.bookings))} bookings`])).on('mouseleave', tip.hide);
  });

  // ---------- the $1,000 bump
  draw('bailRows', 'bail', () => [cur()], (el, data) => {
    const by = (j) => data.filter((r) => r.jail === j).sort((a, b) => num(a.order) - num(b.order)), d = by('All jails'), mine = new Map(by(cur()).map((r) => [r.bail, r])); if (!d.length) return;
    const rh = 36, mt = 4, H = d.length * rh + mt, [W, svg] = base(el, H, 'Share out within a day by total bail'), ml = width(svg, d.map((r) => r.bail), 'n') + 12, x = d3.scaleLinear([0, 100], [ml, W - 42]), tip = tipper(el), star = (r) => r.bail === 'Exactly $1,000', solo = mine.size > 1;
    const g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r, i) => `translate(0,${mt + i * rh})`); g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent');
    g.append('text').attr('class', (r) => (star(r) ? 'n on' : 'n')).attr('x', ml - 12).attr('y', rh / 2).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => r.bail);
    g.append('rect').attr('x', ml).attr('y', 7).attr('height', rh - 14).attr('rx', 2).attr('width', (r) => x(num(r.out_24h)) - ml).style('fill', (r) => (star(r) ? L : M)).attr('fill-opacity', (r) => (star(r) ? 1 : 0.55));
    g.append('text').attr('class', 'v').attr('x', (r) => x(Math.max(num(r.out_24h), solo && mine.has(r.bail) ? num(mine.get(r.bail).out_24h) : 0)) + 14).attr('y', rh / 2).attr('dy', '.35em').text((r) => Math.round(num(r.out_24h)) + '%');
    if (solo) g.filter((r) => mine.has(r.bail)).append('circle').attr('cx', (r) => x(num(mine.get(r.bail).out_24h))).attr('cy', rh / 2).attr('r', 5.5).style('fill', 'var(--ink)').style('stroke', 'var(--ground)').attr('stroke-width', 2);
    g.on('mousemove', (ev, r) => { const q = mine.get(r.bail); tip.show(ev, r.bail, [`${r.out_24h}% out within a day, likely ${r.low}% to ${r.high}%`, `${r.out_72h}% out within three days`, `${fI(num(r.bookings))} bookings`, ...(solo && q ? [['var(--ink)', `${short(cur())}: ${q.out_24h}% of ${fI(num(q.bookings))}`]] : [])]); }).on('mouseleave', tip.hide);
  });
  draw('bailSame', 'bailsame', () => [], (el, data) => {
    const d = data.slice().sort((a, b) => num(b.out_24h_1000) - num(a.out_24h_1000)), rh = 33, mt = 4, H = d.length * rh + mt, [W, svg] = base(el, H, 'Share out within a day at $1,000 and at other amounts, by charge'), ml = width(svg, d.map((r) => r.charge), 'n') + 14, x = d3.scaleLinear([0, 90], [ml, W - 40]), tip = tipper(el);
    const g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r, i) => `translate(0,${mt + i * rh})`); g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent'); const cy = rh / 2, a = (r) => num(r.out_24h_1000), b = (r) => num(r.out_24h_near);
    g.append('line').attr('x1', ml).attr('x2', W - 40).attr('y1', cy).attr('y2', cy).style('stroke', 'var(--grid)');
    g.append('text').attr('class', 'n').attr('x', ml - 14).attr('y', cy).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => r.charge);
    g.append('line').attr('x1', (r) => x(b(r))).attr('x2', (r) => x(a(r))).attr('y1', cy).attr('y2', cy).style('stroke', (r) => (a(r) > b(r) ? L : Q)).attr('stroke-width', 4).attr('stroke-opacity', 0.5);
    g.append('circle').attr('cx', (r) => x(b(r))).attr('cy', cy).attr('r', 6).style('fill', Q); g.append('circle').attr('cx', (r) => x(a(r))).attr('cy', cy).attr('r', 7).style('fill', HI);
    g.append('text').attr('class', 'v').attr('x', (r) => x(Math.max(a(r), b(r))) + 13).attr('y', cy).attr('dy', '.35em').text((r) => Math.round(Math.max(a(r), b(r))) + '%');
    g.append('text').attr('x', (r) => x(Math.min(a(r), b(r))) - 11).attr('y', cy).attr('dy', '.35em').attr('text-anchor', 'end').text((r) => (x(Math.min(a(r), b(r))) - ml > 44 ? Math.round(Math.min(a(r), b(r))) + '%' : ''));
    g.on('mousemove', (ev, r) => tip.show(ev, r.charge, [[HI, `$1,000: ${r.out_24h_1000}% of ${fI(num(r.bookings_1000))}`], [Q, `Other amounts: ${r.out_24h_near}% of ${fI(num(r.bookings_near))}`]])).on('mouseleave', tip.hide);
  });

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
    [...by].filter(([j]) => j !== cur() && j !== t).forEach(([, v]) => svg.append('path').attr('d', ln(v)).style('fill', 'none').style('stroke', 'var(--soft)').attr('stroke-opacity', 0.45));
    svg.append('path').attr('d', ln(by.get(t))).style('fill', 'none').style('stroke', 'var(--quick)').attr('stroke-width', 2.5); svg.append('path').attr('d', ln(by.get(cur()))).style('fill', 'none').style('stroke', HI).attr('stroke-width', 2.5);
    const tip = tipper(el); svg.append('rect').attr('width', W).attr('height', H).style('fill', 'transparent').on('mousemove', (ev) => { const d = Math.max(0, Math.min(30, Math.round(x.invert(d3.pointer(ev, svg.node())[0])))), v = (j) => by.get(j)[d].still_in; tip.show(ev, d === 1 ? 'After 1 day' : `After ${d} days`, [[HI, `${short(cur())}: ${v(cur())}%`], ['var(--quick)', `${short(t)}: ${v(t)}%`]]); }).on('mouseleave', tip.hide);
  });
  const fill = (id, cols) => (tb) => { tb.replaceChildren(...rows(id).filter((r) => r.jail === cur()).sort((a, b) => num(b.bookings) - num(a.bookings)).map((r) => { const tr = document.createElement('tr'); tr.dataset.key = r.key; cols.forEach((k) => { const td = document.createElement('td'), v = r[k]; td.textContent = v === null || v === undefined || v === '' ? 'too few' : isNaN(num(v)) ? v : k === 'bookings' ? fI(num(v)) : num(v).toLocaleString('en-US', {minimumFractionDigits: 1, maximumFractionDigits: 1}); tr.appendChild(td); }); return tr; })); };
  dash.draw('chBody', fill('charges', ['category', 'bookings', 'pct_of_bookings', 'median_hours', 'mean_hours'])); dash.draw('agBody', fill('agencies', ['agency', 'bookings', 'median_hours'])); dash.draw('rcBody', fill('racecounty', ['group', 'booking_pct', 'county_pct', 'times'])); dash.draw('dmBody', fill('demographics', ['group', 'bookings', 'pct', 'median_hours']));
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
    const A = short(cur()), B = short(other()), V2 = 'var(--second)', rh = 128, H = d.length * rh, [W, svg] = base(el, H, `${A} and ${B} on each measure`), sm = W < 560, tip = tipper(el); el.style.minHeight = H + 'px';
    const T = {median: 'Typical stay', out24: 'Out within a day', out72: 'Out within 3 days', in7: 'Still in after a week', in30: 'Still in after 30 days', dui: 'Bookings that are mainly a DUI', duimed: 'Typical stay for just a DUI'}, VD = {real: 'Really different', maybe: 'Probably different', noise: 'Too close to call'};
    const ml = width(svg, [A, B], 'n') + 14, mr = 74, un = (r, v) => f1(v) + (r.unit === '%' ? '%' : ' h');
    const say = (r) => {
      if (r.verdict === 'noise') return 'Close enough that it could be luck.';
      const m = r.key.split('|').pop(), x = num(r.here) - num(r.there), who = x > 0 ? A : B, g = Math.abs(x), n = g < 1 ? f1(g.toFixed(1)) : String(Math.round(g)), hrs = n + (n === '1' ? ' hour' : ' hours');
      return m === 'median' ? `${who}'s typical stay is ${hrs} longer.` : m === 'duimed' ? `${who} holds a DUI ${hrs} longer.` : `${sm ? 'Per' : 'Out of every'} 100 bookings, ${who} has ${n} more${m === 'dui' ? '' : m === 'in7' || m === 'in30' ? ' still in' : ' already out'}.`;
    };
    d.forEach((r, i) => {
      const g = svg.append('g').attr('transform', `translate(0,${i * rh})`), mx = Math.max(num(r.here_hi), num(r.there_hi)), x = d3.scaleLinear([0, mx], [ml, W - mr]), m = r.key.split('|').pop();
      if (i) g.append('line').attr('x1', 0).attr('x2', W).attr('y1', 0).attr('y2', 0).style('stroke', 'var(--line)');
      g.append('text').attr('class', 'mt').attr('x', 0).attr('y', 26).text(T[m]);
      g.append('text').attr('class', 'vd ' + r.verdict).attr('x', W).attr('y', 26).attr('text-anchor', 'end').text(VD[r.verdict]);
      g.append('text').attr('x', 0).attr('y', 47).text(say(r));
      [[A, 'here', HI, 60], [B, 'there', V2, 87]].forEach(([n, k, c, y]) => {
        const v = num(r[k]), lo = num(r[k + '_lo']), hi = num(r[k + '_hi']), h = 21, my = y + h / 2;
        g.append('text').attr('class', 'n').style('fill', c).attr('x', ml - 12).attr('y', my).attr('dy', '.35em').attr('text-anchor', 'end').text(n);
        g.append('rect').attr('x', ml).attr('y', y).attr('width', Math.max(2, x(v) - ml)).attr('height', h).attr('rx', 2).style('fill', c === HI ? L : c);
        g.append('path').attr('d', `M${x(lo)},${my}H${x(hi)}M${x(lo)},${my - 5}v10M${x(hi)},${my - 5}v10`).style('stroke', 'var(--ground)').attr('stroke-width', 4).style('fill', 'none');
        g.append('path').attr('d', `M${x(lo)},${my}H${x(hi)}M${x(lo)},${my - 5}v10M${x(hi)},${my - 5}v10`).style('stroke', 'var(--ink)').attr('stroke-width', 1.5).style('fill', 'none');
        g.append('text').attr('class', 'v').attr('x', x(Math.max(v, hi)) + 11).attr('y', my).attr('dy', '.35em').text(un(r, v));
      });
      g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent').on('mousemove', (ev) => tip.show(ev, T[m], [[HI, `${A}: ${un(r, r.here)}, likely ${un(r, r.here_lo)} to ${un(r, r.here_hi)}`], [V2, `${B}: ${un(r, r.there)}, likely ${un(r, r.there_lo)} to ${un(r, r.there_hi)}`]])).on('mouseleave', tip.hide);
    });
  });

  // ---------- booked, and in a bed
  draw('flowRows', 'flow', () => [cur()], (el, data) => {
    const d = data.filter((r) => r.jail === cur()).sort((a, b) => num(a.order) - num(b.order)); el.style.minHeight = '0'; if (!d.length) return;
    const rh = 42, H = d.length * rh, [W, svg] = base(el, H, 'Share of bookings and of people in a bed by charge'), sm = W < 460, nm = (r) => (sm ? r.charge.replace(' violation', '').replace(' / probation', '').replace('Public order / camping', 'Public order').replace('Holds / other warrants', 'Other holds') : r.charge), ml = width(svg, d.map(nm), 'n') + 12, x = d3.scaleLinear([0, d3.max(d, (r) => Math.max(num(r.booked_pct), num(r.bed_pct)))], [ml, W - 48]), tip = tipper(el);
    const g = svg.append('g').selectAll('g').data(d).join('g').attr('transform', (r, i) => `translate(0,${i * rh})`); g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent');
    g.append('text').attr('class', 'n').attr('x', ml - 12).attr('y', rh / 2).attr('dy', '.35em').attr('text-anchor', 'end').text(nm);
    [['booked_pct', Q, 5], ['bed_pct', L, 21]].forEach(([k, c, y]) => { g.append('rect').attr('x', ml).attr('y', y).attr('height', 14).attr('width', (r) => Math.max(1.5, x(num(r[k])) - ml)).attr('rx', 1.5).style('fill', c); g.append('text').attr('class', 'v').style('font-size', '12px').attr('x', (r) => x(num(r[k])) + 7).attr('y', y + 7).attr('dy', '.35em').text((r) => r1(r[k]) + '%'); });
    g.on('mousemove', (ev, r) => tip.show(ev, r.charge, [[Q, `${r.booked_pct}% of bookings`], [L, `${r.bed_pct}% of people in a bed`]])).on('mouseleave', tip.hide);
  });

  // ---------- the doors
  const DN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const doors = (k, c, word) => draw(k === 'in' ? 'doorIn' : 'doorOut', 'clock', () => [cur()], (el, data) => {
    const d = data.filter((r) => r.jail === cur() && r.door === k); el.style.minHeight = '0'; if (!d.length) return;
    const W0 = el.clientWidth || 500, ml = 40, cw = (W0 - ml) / 24, chh = Math.max(16, Math.min(24, cw)), H = chh * 7 + 24, [W, svg] = base(el, H, `People ${word} by day and hour`), mx = d3.max(d, (r) => num(r.people)), mn = d3.min(d, (r) => num(r.people)), tip = tipper(el);
    svg.append('g').selectAll('text').data(DN).join('text').attr('x', 0).attr('y', (n, i) => i * chh + chh / 2).attr('dy', '.35em').text((n) => n);
    svg.append('g').selectAll('text').data([0, 6, 12, 18]).join('text').attr('x', (h) => ml + h * cw).attr('y', H - 5).text((h) => ['midnight', '6am', 'noon', '6pm'][h / 6]);
    svg.append('g').selectAll('rect').data(d).join('rect').attr('x', (r) => ml + num(r.hour) * cw).attr('y', (r) => num(r.day) * chh).attr('width', Math.max(2, cw - 1.5)).attr('height', chh - 1.5).attr('rx', 1.5).style('fill', (r) => (num(r.people) ? c : 'var(--grid)')).attr('fill-opacity', (r) => (num(r.people) ? 0.13 + 0.87 * (num(r.people) - mn) / (mx - mn || 1) : 0.6))
      .on('mousemove', (ev, r) => tip.show(ev, `${DN[num(r.day)]} ${hl(num(r.hour))}m`, [`${fI(num(r.people))} people ${word}`, `${num(r.pct).toFixed(1)}% of the total`])).on('mouseleave', tip.hide);
  });
  doors('in', 'var(--second)', 'booked in'); doors('out', 'var(--mid)', 'let out');

  // ---------- moves between jails
  const NS = ['Whatcom', 'Skagit', 'Clallam', 'Jefferson', 'Kitsap', 'King · Kirkland', 'King · Issaquah', 'King · DAJD (county jail)', 'King · SCORE', 'King · Kent', 'Kittitas', 'Mason', 'Grays Harbor', 'Pierce', 'Nisqually', 'Thurston', 'Pacific', 'Lewis', 'Wahkiakum', 'Cowlitz', 'Clark'];
  draw('arcs', 'moves', () => [cur()], (el, data) => {
    const js = NS.filter((j) => data.some((r) => r.from === j || r.to === j)), rh = 30, H = js.length * rh + 6, [W, svg] = base(el, H, 'People moving between jails'); el.style.minHeight = H + 'px';
    const ml = width(svg, js.map(short), 'n') + 20, yy = (j) => js.indexOf(j) * rh + rh / 2 + 3, far = d3.max(data, (r) => Math.abs(yy(r.from) - yy(r.to))), lw = (r) => 1 + Math.sqrt(num(r.people)) * (W < 480 ? 0.6 : 0.85), room = W - ml - 14, c = cur(), kind = (r) => (r.from === c ? 'out' : r.to === c ? 'in' : 'o'), tip = tipper(el), col = {out: HI, in: 'var(--second)', o: 'var(--soft)'};
    const path = (r) => { const s = r.from < r.to ? 2 : -2, a = yy(r.from) + s, b = yy(r.to) + s, rx = Math.max(18, Math.abs(a - b) / far * room), top = Math.min(a, b), bot = Math.max(a, b); return `M${ml},${top}A${rx},${(bot - top) / 2} 0 0 1 ${ml},${bot}`; };
    svg.append('g').selectAll('path').data(data.slice().sort((a, b) => (kind(a) !== 'o') - (kind(b) !== 'o') || num(b.people) - num(a.people))).join('path').attr('d', path).style('fill', 'none').style('stroke', (r) => col[kind(r)]).attr('stroke-width', lw).attr('stroke-opacity', (r) => (kind(r) === 'o' ? 0.2 : 0.8)).attr('stroke-linecap', 'round')
      .on('mousemove', (ev, r) => tip.show(ev, `${short(r.from)} to ${short(r.to)}`, [`${fI(num(r.people))} people within a day`])).on('mouseleave', tip.hide);
    const g = svg.append('g').selectAll('g').data(js).join('g').style('cursor', 'pointer').on('click', (ev, j) => { if (rows('jails').some((r) => r.jail === j)) pick(j); });
    g.append('rect').attr('width', ml - 8).attr('height', rh).attr('y', (j) => yy(j) - rh / 2).style('fill', 'transparent');
    g.append('text').attr('class', (j) => (j === c ? 'n on' : 'n')).attr('x', ml - 18).attr('y', yy).attr('dy', '.35em').attr('text-anchor', 'end').text(short); g.append('circle').attr('cx', ml).attr('cy', yy).attr('r', 5).style('fill', (j) => (j === c ? HI : 'var(--ink)')).style('stroke', 'var(--ground)').attr('stroke-width', 2);
  });
  dash.draw('mvList', (el) => {
    const c = cur(), part = (title, k, o) => { const d = rows('moves').filter((r) => r[k] === c).sort((a, b) => num(b.people) - num(a.people)); if (!d.length) return []; const h = document.createElement('h4'), t = document.createElement('div'); h.textContent = title; t.className = 'mvr'; d.slice(0, 6).forEach((r) => { const n = document.createElement('span'), v = document.createElement('b'); n.textContent = short(r[o]); v.textContent = fI(num(r.people)); t.append(n, v); }); return [h, t]; };
    el.replaceChildren(...part('Went to', 'from', 'to'), ...part('Came from', 'to', 'from'));
  });

  // ---------- all jails
  dash.draw('cmpBody', (tb) => {
    const V = (r) => (sort.k === 'jail' ? r.jail : num(r[sort.k]));
    tb.replaceChildren(...rows('jails').slice().sort((a, b) => d3.ascending(V(a), V(b)) * sort.d).map((r) => {
      const tr = document.createElement('tr'); tr.className = 'pick' + (r.jail === cur() ? ' on' : ''); tr.dataset.key = r.key;
      ['jail', 'cohort_bookings', 'median_hours', 'pct_24h', 'pct_72h', 'short_beddays_pct', 'top10_beddays_pct', 'pct_over_30d'].forEach((k) => { const td = document.createElement('td'), v = r[k]; td.textContent = k === 'jail' ? v : k === 'cohort_bookings' ? fI(num(v)) : (r.rough && ['median_hours', 'pct_24h', 'pct_72h'].includes(k) ? '~' : '') + num(v).toFixed(1); if (k === 'pct_72h' || k === 'top10_beddays_pct') { td.className = 'bar'; td.style.setProperty('--v', num(v) / 100); td.style.setProperty('--c', k === 'pct_72h' ? Q : L); } tr.appendChild(td); });
      tr.onclick = () => { pick(r.jail); all('#jail').forEach((e) => e.scrollIntoView({behavior: 'smooth'})); }; return tr;
    }));
  });

  // ---------- DOC holds inside right now
  dash.draw('dn', (el) => put(el, 'docnow', (x) => x.jail === cur(), 'jail=' + esc(cur())));
  dash.draw('dnBody', (tb) => {
    tb.replaceChildren(...rows('docnow').slice().sort((a, b) => num(b.inside_pct) - num(a.inside_pct)).map((x) => {
      const tr = document.createElement('tr'); tr.className = 'pick' + (x.jail === cur() ? ' on' : ''); tr.dataset.key = x.jail;
      ['jail', 'inside_pct', 'booking_pct', 'doc_inside', 'inside'].forEach((k) => { const td = document.createElement('td'); td.textContent = k === 'jail' ? x[k] : k.endsWith('pct') ? num(x[k]).toFixed(1) : fI(num(x[k])); if (k === 'inside_pct') { td.className = 'bar'; td.style.setProperty('--v', num(x[k]) / 100); td.style.setProperty('--c', L); } tr.append(td); });
      tr.onclick = () => pick(x.jail); return tr;
    }));
  });

  dash.draw('df', (el) => put(el, 'docfacts', (x) => x.jail === cur(), 'jail=' + esc(cur())));
  draw('docChart', 'doclen', () => [cur()], (el, data) => {
    const d = data.filter((r) => r.jail === cur()).sort((a, b) => num(a.day) - num(b.day)); if (!d.length) return;
    const H = 230, [W, svg] = base(el, H, 'Finished DOC holds by length in days'), ml = 40, mb = 44, x = d3.scaleBand(d.map((r) => num(r.day)), [ml, W - 2]).padding(0.14), y = d3.scaleLinear([0, d3.max(d, (r) => num(r.holds))], [H - mb, 8]).nice(), tk = y.ticks(4).filter(Number.isInteger);
    svg.append('g').selectAll('line').data(tk).join('line').attr('x1', ml).attr('x2', W).attr('y1', y).attr('y2', y).style('stroke', 'var(--grid)'); svg.append('g').selectAll('text').data(tk).join('text').attr('x', ml - 8).attr('y', y).attr('dy', '.35em').attr('text-anchor', 'end').text(fI);
    svg.append('g').selectAll('text').data([0, 3, 7, 14, 21, 30]).join('text').attr('x', (k) => x(k) + x.bandwidth() / 2).attr('y', H - mb + 18).attr('text-anchor', 'middle').text((k) => k); svg.append('text').attr('x', (ml + W) / 2).attr('y', H - 5).attr('text-anchor', 'middle').text('Days in jail. The last bar is 31 or more.');
    const tip = tipper(el); svg.append('g').selectAll('rect').data(d).join('rect').attr('x', (r) => x(num(r.day))).attr('width', x.bandwidth()).attr('y', (r) => y(num(r.holds))).attr('height', (r) => y(0) - y(num(r.holds))).style('fill', (r) => (num(r.day) > 30 ? Q : L)).on('mousemove', (ev, r) => tip.show(ev, num(r.day) > 30 ? '31 days or more' : num(r.day) === 0 ? 'Under half a day' : `About ${r.day} ${num(r.day) === 1 ? 'day' : 'days'}`, [fI(num(r.holds)) + ' DOC holds'])).on('mouseleave', tip.hide);
  });

  // ---------- what the numbers leave out
  dash.draw('rv', (el) => put(el, 'reviewsum', () => true));
  dash.draw('rvBody', (tb) => {
    const by = d3.group(rows('reviews'), (r) => r.jail);
    tb.replaceChildren(...rows('reviewed').map((r) => {
      const tr = document.createElement('tr'), a = document.createElement('td'), b = document.createElement('td'), c = document.createElement('td'); tr.dataset.key = r.jail; if (r.jail === cur()) tr.className = 'on'; a.textContent = r.jail; b.textContent = r.reviews; c.className = 'links2';
      (by.get(r.jail) || []).slice().sort((x, y) => d3.descending(x.day, y.day)).forEach((x) => { const l = document.createElement('a'); l.href = x.url; l.target = '_blank'; l.rel = 'noopener'; l.textContent = x.posted; c.append(l, ' '); }); tr.append(a, b, c); return tr;
    }));
  });

  // ---------- feeds
  draw('heart', 'heartbeat', () => [cur(), rows('trust').length], (el, data) => {
    const by = d3.group(data, (r) => r.jail), js = [...by.keys()].sort(), tr = new Map(rows('trust').map((r) => [r.jail, r.calendar])), W0 = el.clientWidth, sm = W0 < 640, rh = sm ? 36 : 25, H = js.length * rh + 26, [W, svg] = base(el, H, 'Days each jail was tracked, by jail'); el.style.minHeight = H + 'px';
    const ml = sm ? 0 : width(svg, js.map(short), 'n') + 12, mr = sm ? 0 : width(svg, [...tr.values()]) + 16, T = (d) => new Date(d + 'T00:00'), x = d3.scaleTime([new Date(2026, 1, 5), new Date(2026, 11, 23)], [ml, W - mr]), dy = sm ? 18 : 5, h = sm ? 12 : rh - 10, kind = (s) => (s === 'gap' ? 'gap' : 'on');
    svg.append('g').selectAll('text').data(d3.timeMonth.range(new Date(2026, 1, 1), new Date(2026, 11, 31), sm ? 2 : 1).slice(1)).join('text').attr('x', (d) => x(d)).attr('y', H - 5).text(d3.timeFormat('%b'));
    const tip = tipper(el), day = d3.timeFormat('%b %-d');
    js.forEach((j, i) => {
      const g = svg.append('g').attr('transform', `translate(0,${i * rh})`).style('cursor', 'pointer').on('click', () => { if (rows('jails').some((r) => r.jail === j)) pick(j); }), v = by.get(j), runs = [], c = tr.get(j) || '', miss = /^\d+ days missing|^Stops/.test(c);
      v.forEach((r) => { const k = kind(r.state), l = runs[runs.length - 1]; if (l && l.k === k) l.to = r.day; else runs.push({k, from: r.day, to: r.day}); });
      g.append('rect').attr('width', W).attr('height', rh).style('fill', 'transparent');
      g.append('text').attr('class', j === cur() ? 'n on' : 'n').attr('x', sm ? 0 : ml - 12).attr('y', sm ? 12 : rh / 2).attr('dy', sm ? 0 : '.35em').attr('text-anchor', sm ? 'start' : 'end').text(short(j));
      g.append('text').attr('class', miss ? 'miss' : null).attr('x', W).attr('y', sm ? 12 : rh / 2).attr('dy', sm ? 0 : '.35em').attr('text-anchor', 'end').text(c);
      g.selectAll('.run').data(runs).join('rect').attr('x', (r) => x(T(r.from))).attr('width', (r) => Math.max(2, x(d3.timeDay.offset(T(r.to), 1)) - x(T(r.from)))).attr('y', dy).attr('height', h).style('fill', (r) => (r.k === 'gap' ? 'var(--bad)' : L))
        .on('mousemove', (ev, r) => tip.show(ev, j, [r.k === 'gap' ? 'No bookings came in' : 'Tracking worked', r.from === r.to ? day(T(r.from)) : `${day(T(r.from))} to ${day(T(r.to))}`])).on('mouseleave', tip.hide);
    });
  });
  dash.draw('trustBody', (tb) => { tb.replaceChildren(...rows('trust').slice().sort((a, b) => num(a.order) - num(b.order)).map((r) => { const tr = document.createElement('tr'); tr.className = 'pick' + (r.jail === cur() ? ' on' : ''); tr.dataset.key = r.jail; tr.onclick = () => { if (rows('jails').some((x) => x.jail === r.jail)) pick(r.jail); }; [['jail', r.jail], ['verdict', r.verdict], ['why', r.why]].forEach(([k, v]) => { const td = document.createElement('td'); td.textContent = v; if (k === 'verdict') td.className = 'lv lv-' + r.level; tr.appendChild(td); }); return tr; })); });
  dash.draw('checkGrid', (el) => {
    const d = rows('checks'); el.replaceChildren(); if (!d.length) return;
    const cks = [...new Set(d.map((r) => r.check))], by = new Map(d.map((r) => [r.jail + '|' + r.check, r])), t = document.createElement('table'), hr = document.createElement('tr'), th = document.createElement('thead'), tb = document.createElement('tbody'); t.className = 'yn';
    ['Jail', ...cks].forEach((h) => { const e = document.createElement('th'); e.textContent = h; hr.appendChild(e); }); th.appendChild(hr);
    [...new Set(d.map((r) => r.jail))].sort().forEach((j) => { const tr = document.createElement('tr'); tr.className = 'pick' + (j === cur() ? ' on' : ''); tr.onclick = () => { if (rows('jails').some((r) => r.jail === j)) pick(j); }; const a = document.createElement('td'); a.textContent = j; tr.appendChild(a); cks.forEach((c) => { const td = document.createElement('td'), r = by.get(j + '|' + c); if (r) { td.textContent = r.answer; td.className = 'a-' + r.answer.toLowerCase().replace(' ', ''); } tr.appendChild(td); }); tb.appendChild(tr); });
    t.append(th, tb); el.appendChild(t);
  });
  dash.draw('jailChecks', (el) => { el.replaceChildren(...rows('checks').filter((r) => r.jail === cur()).map((r) => { const d = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span'), n = document.createElement('div'); d.className = 'crow'; b.textContent = r.check + ': '; s.textContent = r.answer; s.className = 'a-' + r.answer.toLowerCase().replace(' ', ''); n.className = 'muted'; n.textContent = r.note; d.append(b, s, n); return d; })); });
})();
