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

test('a changed PDF is archived again, an unchanged repeat is not', async () => {
  const s3 = fakeS3();
  _setS3ForTest(s3);
  await archiveRawPdf(Buffer.from('v1'), URL_);
  await archiveRawPdf(Buffer.from('v1'), URL_);
  await archiveRawPdf(Buffer.from('v2'), URL_);
  await archiveRawPdf(Buffer.from('v2'), URL_);
  assert.equal(pdfPuts(s3).length, 2);
});

test('after a restart (empty in-memory cache) the manifest still prevents a duplicate', async () => {
  const s3 = fakeS3();
  _setS3ForTest(s3);
  await archiveRawPdf(Buffer.from('v1'), URL_);
  _setS3ForTest(s3); // simulate process restart: cache cleared, bucket kept
  await archiveRawPdf(Buffer.from('v1'), URL_);
  assert.equal(pdfPuts(s3).length, 1);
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
  const a = Buffer.from('pdf A');
  const b = Buffer.from('pdf B!');
  const keys = [
    ['mason/incustdy/20260101T000000Z_aaaaaaaaaaaa.pdf', a],
    ['mason/incustdy/20260102T000000Z_aaaaaaaaaaaa.pdf', a], // dup of the first
    ['mason/incustdy/20260103T000000Z_bbbbbbbbbbbb.pdf', b],
    ['mason/incustdy/20260104T000000Z_aaaaaaaaaaaa.pdf', a], // dup again (A,B,A pattern)
    ['mason/release_stats48hrs/20260101T000000Z_aaaaaaaaaaaa.pdf', a], // same hash, different source: NOT a dup
  ];
  for (const [k, v] of keys) s3.objects.set(k, v);
  const lines = keys.slice(0, 4).map(([key], i) =>
    JSON.stringify({ file: 'incustdy.pdf', fetchedAt: `2026-01-0${i + 1}`, sha256: 'x', key }));
  s3.objects.set('mason/manifest.ndjson', Buffer.from(lines.join('\n') + '\n'));
}

test('dedupe dry run reports duplicates and deletes nothing', async () => {
  const s3 = fakeS3WithList();
  _setS3ForTest(s3);
  seedDuplicates(s3);
  const r = await dedupeArchivedPdfs();
  assert.equal(r.dryRun, true);
  assert.equal(r.duplicatesToDelete, 2);
  assert.equal(r.uniquePdfs, 3);
  assert.equal(s3.deleted.length, 0);
});

test('dedupe keeps earliest copy, repoints manifest, never touches other sources or the manifest', async () => {
  const s3 = fakeS3WithList();
  _setS3ForTest(s3);
  seedDuplicates(s3);
  const r = await dedupeArchivedPdfs({ dryRun: false });
  assert.equal(r.deleted, 2);
  assert.deepEqual(s3.deleted.sort(), [
    'mason/incustdy/20260102T000000Z_aaaaaaaaaaaa.pdf',
    'mason/incustdy/20260104T000000Z_aaaaaaaaaaaa.pdf',
  ]);
  assert.ok(s3.objects.has('mason/incustdy/20260101T000000Z_aaaaaaaaaaaa.pdf'));
  assert.ok(s3.objects.has('mason/release_stats48hrs/20260101T000000Z_aaaaaaaaaaaa.pdf'));
  assert.ok(s3.objects.has('mason/manifest.ndjson'));
  // Every manifest line still points at an object that exists, and the list has no repeats.
  for (const line of s3.objects.get('mason/manifest.ndjson').toString().trim().split('\n')) {
    assert.ok(s3.objects.has(JSON.parse(line).key));
  }
  const listed = await listArchivedPdfs('incustdy.pdf');
  assert.equal(listed.length, 2);
});
