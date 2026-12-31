import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStaysRouter } from '../routes/stays.js';

test('stays page and its data are served, with no names or dates in the data', async () => {
  const app = express();
  app.use(createStaysRouter());
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/stays`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Washington Jail Statistics/);
    assert.match(html, /googletagmanager/);
    for (const m of html.matchAll(/(?:src|href)="(\/stays\/[^"]+)"/g)) assert.equal((await fetch(base + m[1])).status, 200, m[1]);
    const data = await (await fetch(`${base}/stays/data.json`)).json();
    assert.equal(data.bookings, undefined, 'the per-booking file stays off the public site');
    assert.deepEqual(Object.keys(data.recid).sort(), ['again', 'again_pct', 'jail', 'key', 'other_pct', 'releases', 'same_pct', 'view']);
    assert.ok(data.recid.releases.v.every((n) => n >= 100), 'recidivism rows need 100 releases');
    for (const set of Object.values(data)) for (const col of Object.keys(set)) assert.ok(!/name|booking_key|person|dob/i.test(col), col);
    const rows = (t) => t.v ?? [], small = (set, col, least) => rows(data[set][col]).filter((v) => v !== null && v < least).length;
    for (const [set, col] of [['charges', 'bookings'], ['agencies', 'bookings'], ['lines', 'bookings'], ['moves', 'people'], ['docnow', 'doc_inside'], ['recid', 'again']]) assert.equal(small(set, col, 5), 0, `${set} has a group under 5`);
    assert.ok(rows(data.reviews.url).every((u) => u.startsWith('https://doh.wa.gov/')));
  } finally {
    server.close();
  }
});
