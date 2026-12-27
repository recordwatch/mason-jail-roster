import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// roster-data.js imports events.js, which imports db.js, which opens a
// SQLite file at import time based on RAILWAY_VOLUME_MOUNT_PATH — set that
// to an isolated temp dir before roster-data.js is ever imported, same as
// events.test.js does, so tests don't touch the real /data path.
let normalizeCharge, normalizeReleaseType, resolveReleaseTypeCode, categorizeChargeType;

before(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mason-roster-data-test-'));
  process.env.RAILWAY_VOLUME_MOUNT_PATH = tmpDir;
  ({ normalizeCharge, normalizeReleaseType, resolveReleaseTypeCode, categorizeChargeType } = await import('../roster-data.js'));
});

test('normalizeCharge collapses a bare "Protect" fragment into PROTECTION ORDER VIOLATION', () => {
  assert.equal(normalizeCharge('Protect'), 'PROTECTION ORDER VIOLATION');
});

test('normalizeCharge treats a bare "Simple" fragment as Simple Assault, not a drug charge', () => {
  // "Assault, Simple" is a single real charge with an internal comma; the
  // charges field gets comma-split upstream, so "Simple" arrives here as
  // its own fragment and must resolve the same way "Assault" does so the
  // post-split dedup collapses them back into one ASSAULT entry.
  assert.equal(normalizeCharge('Assault'), 'ASSAULT');
  assert.equal(normalizeCharge('Simple'), 'ASSAULT');
});

test('normalizeCharge strips a statute prefix with no space and/or a lowercase title letter', () => {
  assert.equal(normalizeCharge('9a.56.360Theft'), 'THEFT');
  assert.equal(normalizeCharge('9a.56.360Court Commitment'), 'Court Commitment');
  assert.equal(normalizeCharge('46.61.502DUI Alcohol or Drugs'), 'DUI / ALCOHOL OFFENSE');
});

test('normalizeCharge strips a statute prefix with a subsection and/or a bare leading parenthetical', () => {
  assert.equal(normalizeCharge('46.61.502(6)(A)DUI Alcohol or Drugs'), 'DUI / ALCOHOL OFFENSE');
  assert.equal(normalizeCharge('9A.88.010 (O)Sex Offense'), 'SEX OFFENSE');
  assert.equal(normalizeCharge('(O)Traffic Accident'), 'Traffic Accident');
});

test('normalizeCharge merges Resisting/Interfering w/Police/Obstructing Justice/Police', () => {
  assert.equal(normalizeCharge('Resisting'), 'RESISTING/OBSTRUCTING LAW ENFORCEMENT');
  assert.equal(normalizeCharge('Interfering w/Police'), 'RESISTING/OBSTRUCTING LAW ENFORCEMENT');
  assert.equal(normalizeCharge('Obstructing Justice'), 'RESISTING/OBSTRUCTING LAW ENFORCEMENT');
  assert.equal(normalizeCharge('Police'), 'RESISTING/OBSTRUCTING LAW ENFORCEMENT');
  assert.equal(normalizeCharge('Resisting Interfering w/Police'), 'RESISTING/OBSTRUCTING LAW ENFORCEMENT');
});

test('normalizeCharge merges Theft and Property', () => {
  assert.equal(normalizeCharge('Theft'), 'THEFT');
  assert.equal(normalizeCharge('Property'), 'THEFT');
});

test('normalizeCharge merges Burglary/Resident/Unlawf Ent', () => {
  assert.equal(normalizeCharge('Burglary'), 'BURGLARY');
  assert.equal(normalizeCharge('Resident'), 'BURGLARY');
  assert.equal(normalizeCharge('Unlawf Ent'), 'BURGLARY');
  assert.equal(normalizeCharge('Burglary Resident Unlawf Ent'), 'BURGLARY');
});

test('normalizeCharge merges Threatening/Intimidation', () => {
  assert.equal(normalizeCharge('Threatening'), 'THREATENING/INTIMIDATION');
  assert.equal(normalizeCharge('Intimidation'), 'THREATENING/INTIMIDATION');
});

test('normalizeCharge merges Controlled Substance/Posession/Cont Subst/Paraphernalia into DRUG POSSESSION', () => {
  assert.equal(normalizeCharge('Controlled Substance'), 'DRUG POSSESSION');
  assert.equal(normalizeCharge('Posession'), 'DRUG POSSESSION');
  assert.equal(normalizeCharge('Cont Subst'), 'DRUG POSSESSION');
  assert.equal(normalizeCharge('Posess Paraphenalia'), 'DRUG POSSESSION');
});

test('normalizeCharge merges Kidnapping/Abduction', () => {
  assert.equal(normalizeCharge('Kidnapping'), 'KIDNAPPING');
  assert.equal(normalizeCharge('Abduction'), 'KIDNAPPING');
});

test('normalizeCharge merges Receive/Posess Stolen Property', () => {
  assert.equal(normalizeCharge('Receive'), 'RECEIVING/POSSESSING STOLEN PROPERTY');
  assert.equal(normalizeCharge('Posess Stolen Property'), 'RECEIVING/POSSESSING STOLEN PROPERTY');
});

test('normalizeCharge merges Sex Offense and Sex Offender Fail to Register', () => {
  assert.equal(normalizeCharge('Sex Offense'), 'SEX OFFENSE');
  assert.equal(normalizeCharge('SEX OFFENDER FAIL TO REGISTER'), 'SEX OFFENSE');
});

test('normalizeCharge merges Fraud/Forgery/Credit Card/ATM Fraud/Impersonation', () => {
  assert.equal(normalizeCharge('Fraud'), 'FRAUD');
  assert.equal(normalizeCharge('Forgery'), 'FRAUD');
  assert.equal(normalizeCharge('Credit Card'), 'FRAUD');
  assert.equal(normalizeCharge('ATM Fraud'), 'FRAUD');
  assert.equal(normalizeCharge('Fraud Impersonation'), 'FRAUD');
});

test('normalizeCharge merges DUI variants and Alcohol Offense', () => {
  assert.equal(normalizeCharge('DUI Alcohol or Drugs'), 'DUI / ALCOHOL OFFENSE');
  assert.equal(normalizeCharge('46.61.021DUI Alcohol or Drugs'), 'DUI / ALCOHOL OFFENSE');
  assert.equal(normalizeCharge('Alcohol Offense'), 'DUI / ALCOHOL OFFENSE');
});

test('normalizeCharge merges Vehicle: Automobile and From Mtr Veh', () => {
  assert.equal(normalizeCharge('Vehicle: Automobile'), 'THEFT FROM MOTOR VEHICLE');
  assert.equal(normalizeCharge('From Mtr Veh'), 'THEFT FROM MOTOR VEHICLE');
});

test('normalizeCharge merges All Other/Other/Not Classified', () => {
  assert.equal(normalizeCharge('All Other'), 'OTHER');
  assert.equal(normalizeCharge('Other'), 'OTHER');
  assert.equal(normalizeCharge('Not Classified'), 'OTHER');
});

test('normalizeCharge merges Knife into ASSAULT', () => {
  assert.equal(normalizeCharge('Knife'), 'ASSAULT');
});

test('normalizeCharge leaves an unrelated charge with "theft" as a substring alone', () => {
  assert.equal(normalizeCharge('Possess Vehicle Theft Tools'), 'Possess Vehicle Theft Tools');
});

test('resolveReleaseTypeCode folds JRR/SRR/IIR record-source prefixes back to the plain code', () => {
  assert.equal(resolveReleaseTypeCode('JRRPR'), 'RPR');
  assert.equal(resolveReleaseTypeCode('SRRPR'), 'RPR');
  assert.equal(resolveReleaseTypeCode('JRRCB'), 'RCB');
  assert.equal(resolveReleaseTypeCode('IIRCB'), 'RCB');
  assert.equal(resolveReleaseTypeCode('IIRBM'), 'RBM');
  assert.equal(resolveReleaseTypeCode('IIRBB'), 'RBB');
  assert.equal(resolveReleaseTypeCode('SRRBB'), 'RBB');
  assert.equal(resolveReleaseTypeCode('IIRCC'), 'RCC');
  assert.equal(resolveReleaseTypeCode('JRRCC'), 'RCC');
});

test('resolveReleaseTypeCode leaves plain and unrecognized codes alone', () => {
  assert.equal(resolveReleaseTypeCode('RPR'), 'RPR');
  assert.equal(resolveReleaseTypeCode('IAB'), 'IAB');
  assert.equal(resolveReleaseTypeCode('EHM'), 'EHM');
});

test('normalizeReleaseType groups JRRPR/SRRPR/ROA with RPR into the PR bucket', () => {
  assert.equal(normalizeReleaseType('JRRPR'), 'PR');
  assert.equal(normalizeReleaseType('SRRPR'), 'PR');
  assert.equal(normalizeReleaseType('ROA'), 'PR');
  assert.equal(normalizeReleaseType('RPR'), 'PR');
});

test('normalizeReleaseType groups JRRCB/IIRCB with RCB/RBB into the BAIL bucket', () => {
  assert.equal(normalizeReleaseType('JRRCB'), 'BAIL');
  assert.equal(normalizeReleaseType('IIRCB'), 'BAIL');
  assert.equal(normalizeReleaseType('SRRBB'), 'BAIL');
});

test('categorizeChargeType groups violent charges', () => {
  assert.equal(categorizeChargeType('ASSAULT'), 'Violent Crime');
  assert.equal(categorizeChargeType('THREATENING/INTIMIDATION'), 'Violent Crime');
  assert.equal(categorizeChargeType('KIDNAPPING'), 'Violent Crime');
  assert.equal(categorizeChargeType('SEX OFFENSE'), 'Violent Crime');
  assert.equal(categorizeChargeType('Robbery'), 'Violent Crime');
  assert.equal(categorizeChargeType('Robbery/Burglary (Strongarm)'), 'Violent Crime');
});

test('categorizeChargeType groups property charges', () => {
  assert.equal(categorizeChargeType('THEFT'), 'Property Crime');
  assert.equal(categorizeChargeType('BURGLARY'), 'Property Crime');
  assert.equal(categorizeChargeType('RECEIVING/POSSESSING STOLEN PROPERTY'), 'Property Crime');
  assert.equal(categorizeChargeType('THEFT FROM MOTOR VEHICLE'), 'Property Crime');
  assert.equal(categorizeChargeType('FRAUD'), 'Property Crime');
});

test('categorizeChargeType groups drug and DUI/traffic charges', () => {
  assert.equal(categorizeChargeType('DRUG POSSESSION'), 'Drug Offense');
  assert.equal(categorizeChargeType('DUI / ALCOHOL OFFENSE'), 'DUI / Traffic');
  assert.equal(categorizeChargeType('Traffic Offense'), 'DUI / Traffic');
});

test('categorizeChargeType groups court/supervision violations separately from resisting', () => {
  assert.equal(categorizeChargeType('PROBATION VIOLATION'), 'Court / Supervision Violation');
  assert.equal(categorizeChargeType('FAILURE TO APPEAR'), 'Court / Supervision Violation');
  assert.equal(categorizeChargeType('RESISTING/OBSTRUCTING LAW ENFORCEMENT'), 'Resisting/Obstructing Law Enforcement');
});

test('categorizeChargeType falls back to Other for unrecognized charges', () => {
  assert.equal(categorizeChargeType('OTHER'), 'Other');
  assert.equal(categorizeChargeType('Some Unrecognized Charge'), 'Other');
});

// ── Release PDF text: the last release must not be lost to the closing total line ──

let parseReleaseStatsText;
before(async () => {
  ({ parseReleaseStatsText } = await import('../roster-data.js'));
});

const HEADER = [
  'Report Includes:',
  'All release dates between `46367.9` and `46369.9`, All release dispositions, All name numbers, All',
  'location types, All level 1 locations',
  'rpjlbri.x112/13/26',
  'Mason County Emergency Communications',
  'Bail and Release Information',
  'Date/Time OutInmate NameRelease TypeCredit ServedBail Payment',
].join('\n');

test('release PDF: a single release followed by the total line is parsed', () => {
  const text = `${HEADER}\n12/12/26 16:09:46DOE, JANE A.Adult, Released to\nOwn Custody\n7 d 6 h 44 m$500.00\nTotal Bail Payment:  $500.00`;
  const m = parseReleaseStatsText(text);
  assert.equal(m.size, 1);
  assert.deepEqual(m.get('DOE, JANE A'), {
    releaseDateTime: '2026-12-12T16:09:46', releaseType: 'Adult, Released to Own Custody', timeServed: '7d6h44m', bail: '$500.00',
  });
});

test('release PDF: several releases, page header between them, all parsed', () => {
  const text = `${HEADER}
12/12/26 08:00:00ROE, RICHARD B.Adult, Released to
Own Custody
1 d 2 h 3 m$0.00
Mason County Emergency Communications
Bail and Release Information
Date/Time OutInmate NameRelease TypeCredit ServedBail Payment
12/13/26 09:30:00POE, SAM C.BM2 d 0 h 0 m$1,000.00
12/13/26 22:15:00LOE, PAT D.Adult, Released to
Other Agency
0 d 5 h 10 m$0.00
Total Bail Payment:  $1,000.00`;
  const m = parseReleaseStatsText(text);
  assert.deepEqual([...m.keys()], ['ROE, RICHARD B', 'POE, SAM C', 'LOE, PAT D']);
  assert.equal(m.get('POE, SAM C').releaseType, 'BM');
  assert.equal(m.get('LOE, PAT D').releaseDateTime, '2026-12-13T22:15:00');
});

test('release PDF: no releases, blank text, or a garbled record gives an empty map', () => {
  assert.equal(parseReleaseStatsText(`${HEADER}\nTotal Bail Payment:  $0.00`).size, 0);
  assert.equal(parseReleaseStatsText('').size, 0);
  assert.equal(parseReleaseStatsText(`${HEADER}\n12/12/26 16:09:46DOE, JANE A. no time or bail here\nTotal Bail Payment:  $0.00`).size, 0);
});

// ── Release matching: a name-only match must have a real time, not before booking ──

let formatReleased, usableReleaseInfo;
before(async () => {
  ({ formatReleased, usableReleaseInfo } = await import('../roster-data.js'));
});

const info = (releaseDateTime) => ({ releaseDateTime, releaseType: 'BM', timeServed: '1d0h0m', bail: '$0.00' });
const booking = (bookDate) => ({ name: 'DOE, JANE', bookDate, charges: ['THEFT'] });

test('release match: a parseable time after the booking is used', () => {
  const stats = new Map([['DOE, JANE', info('2026-12-10T14:30:00')]]);
  const r = formatReleased(booking('2026-12-09T08:00:00'), stats);
  assert.match(r.text, /Released: 2026-12-10T14:30:00 \| Time served: 1d6h30m/);
});

test('release match: a time before the booking (an earlier stay) falls back to detected', () => {
  const stats = new Map([['DOE, JANE', info('2026-12-08T10:00:00')]]);
  const r = formatReleased(booking('2026-12-09T08:00:00'), stats);
  assert.doesNotMatch(r.text, /2026-12-08T10:00:00/);
  assert.doesNotMatch(r.text, /Bail Posted|\(/);
  assert.match(r.text, /Released: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
});

test('release match: unparseable, date-only, blank and impossible times fall back', () => {
  for (const bad of ['Pending', '2026-12-10', '', '2026-13-45T10:00:00', '2026-12-10T25:00:00', undefined]) {
    assert.equal(usableReleaseInfo(info(bad), '2026-12-09T08:00:00'), null, String(bad));
  }
});

test('release match: same time as booking is allowed; unknown book date accepts a parseable time', () => {
  assert.ok(usableReleaseInfo(info('2026-12-09T08:00:00'), '2026-12-09T08:00:00'));
  assert.ok(usableReleaseInfo(info('2026-12-10T14:30:00'), 'Unknown'));
  assert.ok(usableReleaseInfo(info('2026-12-10T14:30:00'), undefined));
  assert.equal(usableReleaseInfo(undefined, '2026-12-09T08:00:00'), null);
});

// ── Name suffixes (Jr, Sr, II, III, IV) must stay on the name, not the release type ──

const one = (line) => parseReleaseStatsText(`${HEADER}\n${line}\nTotal Bail Payment:  $0.00`);
const only = (m) => { assert.equal(m.size, 1, [...m.keys()].join(' | ')); return [...m.entries()][0]; };

test('release PDF, old format: JR/SR/II/III/IV before the code stay on the name', () => {
  const cases = [
    ['SMITH, JOHN D. JRRPR', 'SMITH, JOHN D JR', 'RPR'],
    ['SMITH, JOHN D.JRRPR', 'SMITH, JOHN D JR', 'RPR'],
    ['LEE, KIM SRRCB', 'LEE, KIM SR', 'RCB'],
    ['DOE, ALEX Q. IIRCC', 'DOE, ALEX Q II', 'RCC'],
    ['DOE, ALEX Q.IIIRBM', 'DOE, ALEX Q III', 'RBM'],
    ['ROE, SAM T. IVRPR', 'ROE, SAM T IV', 'RPR'],
    ['SMITH, JOHN D. JR.RPR', 'SMITH, JOHN D JR', 'RPR'],
  ];
  for (const [text, name, type] of cases) {
    const [k, v] = only(one(`12/12/26 08:00:00${text}1 d 2 h 3 m$0.00`));
    assert.equal(k, name, text);
    assert.equal(v.releaseType, type, text);
  }
});

test('release PDF, new format: Jr/Sr stay on the name, II/III/IV too', () => {
  const type = 'Adult, Released to Own Custody';
  const cases = [
    ['SMITH, JOHN D. Jr', 'SMITH, JOHN D JR'],
    ['LEE, KIM Sr', 'LEE, KIM SR'],
    ['DOE, ALEX Q. II', 'DOE, ALEX Q II'],
    ['DOE, ALEX Q. III', 'DOE, ALEX Q III'],
    ['ROE, SAM T. IV', 'ROE, SAM T IV'],
  ];
  for (const [nm, name] of cases) {
    const [k, v] = only(one(`12/12/26 08:00:00${nm}${type} 1 d 2 h 3 m$0.00`));
    assert.equal(k, name, nm);
    assert.equal(v.releaseType, type, nm);
  }
});

test('release PDF: names without a suffix are unchanged in both formats', () => {
  const [k1, v1] = only(one('12/12/26 08:00:00BARNACASCEL, LEON D.RNF3 d 3 h 27 m$0.00'));
  assert.equal(k1, 'BARNACASCEL, LEON D'); assert.equal(v1.releaseType, 'RNF');
  const [k2, v2] = only(one('12/12/26 08:00:00BENTLEY, JONATHAN T.Adult, Released to Own Custody 1 d 2 h 14 m$0.00'));
  assert.equal(k2, 'BENTLEY, JONATHAN T'); assert.equal(v2.releaseType, 'Adult, Released to Own Custody');
});

test('release PDF: a suffix with no recognizable code after it is not guessed at', () => {
  // "JR" followed by something that is not an R-code: falls back to the old parse.
  const [k, v] = only(one('12/12/26 08:00:00SMITH, JOHN D. JRXYZ1 d 2 h 3 m$0.00'));
  assert.equal(k, 'SMITH, JOHN D');
  assert.equal(v.releaseType, 'JRXYZ');
});

test('release PDF: a suffixed release matches its booking by name', async () => {
  const { formatReleased } = await import('../roster-data.js');
  const m = one('12/12/26 08:00:00SMITH, JOHN D. JRRPR1 d 2 h 3 m$0.00');
  const r = formatReleased({ name: 'SMITH, JOHN D JR', bookDate: '2026-12-11T06:00:00', charges: ['THEFT'] }, m);
  assert.match(r.text, /Released: 2026-12-12T08:00:00/);
});
