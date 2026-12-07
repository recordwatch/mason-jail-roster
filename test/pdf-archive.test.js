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
