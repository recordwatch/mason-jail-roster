import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rosterDropCheck, MAX_DROP_RATIO, MAX_DROP_PEOPLE } from '../roster-guard.js';

// A roster Map like extractBookings() returns, keyed by booking #.
const roster = ids => new Map(ids.map(id => [String(id), { name: `PERSON ${id}` }]));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('limits are more than half and more than 10', () => {
  assert.equal(MAX_DROP_RATIO, 0.5);
  assert.equal(MAX_DROP_PEOPLE, 10);
});

test('first run (no previous roster) with people listed goes through', () => {
  assert.equal(rosterDropCheck(null, roster(range(1, 50))).ok, true);
});

test('a roster that parses to nobody is refused, first run or not', () => {
  assert.deepEqual(rosterDropCheck(null, roster([])), { ok: false, reason: 'empty', listed: 0, was: 0, missing: 0 });
  const r = rosterDropCheck(roster(range(1, 50)), roster([]));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty');
});

test('unchanged roster goes through', () => {
  const r = rosterDropCheck(roster(range(1, 50)), roster(range(1, 50)));
  assert.deepEqual(r, { ok: true, listed: 50, was: 50, missing: 0 });
});

test('worst real day: 9 of 50 leave -> goes through', () => {
  const r = rosterDropCheck(roster(range(1, 50)), roster(range(10, 52)));
  assert.equal(r.ok, true);
  assert.equal(r.missing, 9);
});

test('exactly half (25 of 50) goes through; 26 of 50 is refused', () => {
  assert.equal(rosterDropCheck(roster(range(1, 50)), roster(range(26, 50))).ok, true);
  const r = rosterDropCheck(roster(range(1, 50)), roster(range(27, 50)));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'drop');
  assert.equal(r.missing, 26);
});

test('a partial PDF with only the first page (10 of 50) is refused', () => {
  const r = rosterDropCheck(roster(range(1, 50)), roster(range(1, 10)));
  assert.equal(r.ok, false);
  assert.equal(r.missing, 40);
});

test('missing people hidden by as many junk new rows (head count flat) are still counted', () => {
  const r = rosterDropCheck(roster(range(1, 50)), roster([...range(1, 20), ...range(901, 930)]));
  assert.equal(r.listed, 50);
  assert.equal(r.missing, 30);
  assert.equal(r.ok, false);
});

test('small roster: more than half missing but not more than 10 -> goes through', () => {
  // 10 of 14 missing: over half, but only 10 people.
  assert.equal(rosterDropCheck(roster(range(1, 14)), roster(range(11, 14))).ok, true);
  // 11 of 14 missing: refused.
  assert.equal(rosterDropCheck(roster(range(1, 14)), roster(range(12, 14))).ok, false);
});

test('previous roster file that parses to nobody: any non-empty roster goes through', () => {
  assert.equal(rosterDropCheck(roster([]), roster(range(1, 5))).ok, true);
});
