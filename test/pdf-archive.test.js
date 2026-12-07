import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.AWS_S3_BUCKET_NAME = 'test-bucket';
const { archiveRawPdf, _setS3ForTest } = await import('../pdf-archive.js');

// In-memory S3 with real latency, so overlapping calls interleave the way
// they do against the actual bucket.
function fakeS3() {
  const objects = new Map();
  const puts = [];
  return {
    objects,
    puts,
    async send(cmd) {
      await new Promise(r => setTimeout(r, 10));
      const { Key, Body } = cmd.input;
      if (cmd.constructor.name === 'PutObjectCommand') {
        puts.push(Key);
        objects.set(Key, Buffer.from(Body));
        return {};
      }
      if (!objects.has(Key)) {
        const e = new Error('NoSuchKey');
        e.name = 'NoSuchKey';
        throw e;
      }
      return { Body: [objects.get(Key)] };
    },
  };
}

const URL_ = 'https://example.test/reports/incustdy.pdf';
const pdfPuts = s3 => s3.puts.filter(k => k.endsWith('.pdf'));

test('overlapping archives of identical bytes upload exactly once', async () => {
  const s3 = fakeS3();
  _setS3ForTest(s3);
  const buf = Buffer.from('same pdf bytes');
  await Promise.all(Array.from({ length: 10 }, () => archiveRawPdf(buf, URL_)));
  assert.equal(pdfPuts(s3).length, 1);
  const manifest = s3.objects.get('mason/manifest.ndjson').toString().trim().split('\n');
  assert.equal(manifest.length, 1);
});

test('slightly different bytes on the same day are not archived again (one per day)', async () => {
  const s3 = fakeS3();
  _setS3ForTest(s3);
  await archiveRawPdf(Buffer.from('v1'), URL_);
  await archiveRawPdf(Buffer.from('v2'), URL_);
  await archiveRawPdf(Buffer.from('v3'), URL_);
  assert.equal(pdfPuts(s3).length, 1);
});

test('the next day archives again, even after a restart', async () => {
  const s3 = fakeS3();
  _setS3ForTest(s3);
  await archiveRawPdf(Buffer.from('v1'), URL_);
  // Age the manifest entry to yesterday and simulate a restart.
  const yesterday = new Date(Date.now() - 26 * 3600 * 1000).toISOString();
  const aged = s3.objects.get('mason/manifest.ndjson').toString().replace(/"fetchedAt":"[^"]+"/, `"fetchedAt":"${yesterday}"`);
  s3.objects.set('mason/manifest.ndjson', Buffer.from(aged));
  _setS3ForTest(s3);
  await archiveRawPdf(Buffer.from('v2'), URL_);
  assert.equal(pdfPuts(s3).length, 2);
});

// ── dedupeArchivedPdfs ───────────────────────────────────────────────────────

import { dedupeArchivedPdfs, listArchivedPdfs } from '../pdf-archive.js';

function fakeS3WithList() {
  const base = fakeS3();
  const send = base.send.bind(base);
  base.deleted = [];
  base.send = async cmd => {
    const name = cmd.constructor.name;
    if (name === 'ListObjectsV2Command') {
      return { Contents: [...base.objects].map(([Key, v]) => ({ Key, Size: v.length })), IsTruncated: false };
    }
    if (name === 'DeleteObjectsCommand') {
      for (const { Key } of cmd.input.Delete.Objects) { base.objects.delete(Key); base.deleted.push(Key); }
      return {};
    }
    return send(cmd);
  };
  return base;
}

function seedDuplicates(s3) {
  const keys = [
    // Dec 1 (Pacific): three copies, different bytes -> keep the earliest
    ['mason/incustdy/20261201T080000Z_aaaaaaaaaaaa.pdf', Buffer.from('a1')],
    ['mason/incustdy/20261201T140000Z_bbbbbbbbbbbb.pdf', Buffer.from('a2')],
    ['mason/incustdy/20261201T200000Z_cccccccccccc.pdf', Buffer.from('a3')],
    // Dec 2: one copy
    ['mason/incustdy/20261202T200000Z_dddddddddddd.pdf', Buffer.from('b1')],
    // Different source file, same day as the first -> its own group
    ['mason/release_stats48hrs/20261201T080500Z_eeeeeeeeeeee.pdf', Buffer.from('c1')],
  ];
  for (const [k, v] of keys) s3.objects.set(k, v);
  const lines = keys.slice(0, 4).map(([key], i) =>
    JSON.stringify({ file: 'incustdy.pdf', fetchedAt: ['2026-12-01T08:00:00Z', '2026-12-01T14:00:00Z', '2026-12-01T20:00:00Z', '2026-12-02T20:00:00Z'][i], sha256: 'x', key }));
  s3.objects.set('mason/manifest.ndjson', Buffer.from(lines.join('\n') + '\n'));
}

test('dedupe dry run reports extras and deletes nothing', async () => {
  const s3 = fakeS3WithList();
  _setS3ForTest(s3);
  seedDuplicates(s3);
  const r = await dedupeArchivedPdfs();
  assert.equal(r.dryRun, true);
  assert.equal(r.duplicatesToDelete, 2);
  assert.equal(r.keptPdfs, 3);
  assert.equal(s3.deleted.length, 0);
});

test('dedupe keeps the earliest per day per source, fixes the manifest, leaves everything else', async () => {
  const s3 = fakeS3WithList();
  _setS3ForTest(s3);
  seedDuplicates(s3);
  const r = await dedupeArchivedPdfs({ dryRun: false });
  assert.equal(r.deleted, 2);
  assert.deepEqual(s3.deleted.sort(), [
    'mason/incustdy/20261201T140000Z_bbbbbbbbbbbb.pdf',
    'mason/incustdy/20261201T200000Z_cccccccccccc.pdf',
  ]);
  assert.ok(s3.objects.has('mason/incustdy/20261201T080000Z_aaaaaaaaaaaa.pdf'));
  assert.ok(s3.objects.has('mason/incustdy/20261202T200000Z_dddddddddddd.pdf'));
  assert.ok(s3.objects.has('mason/release_stats48hrs/20261201T080500Z_eeeeeeeeeeee.pdf'));
  // Every manifest line points at an object that still exists, and the newest line survives.
  const lines = s3.objects.get('mason/manifest.ndjson').toString().trim().split('\n').map(l => JSON.parse(l));
  for (const e of lines) assert.ok(s3.objects.has(e.key));
  assert.equal(lines.at(-1).fetchedAt, '2026-12-02T20:00:00Z');
  const listed = await listArchivedPdfs('incustdy.pdf');
  assert.equal(listed.length, 2);
});
