import crypto from 'crypto';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

// Railway's "AWS SDK preset" injects these into the environment when a
// Storage Bucket is connected to this service. AWS_S3_URL_STYLE is
// Railway's own addition (not a standard AWS SDK variable) signaling
// whether the bucket needs path-style addressing ("path") or the default
// virtual-hosted style ("virtual") - read here rather than hardcoded per
// instruction, since guessing wrong causes signature failures.
const BUCKET = process.env.AWS_S3_BUCKET_NAME;
const FORCE_PATH_STYLE = (process.env.AWS_S3_URL_STYLE || '').toLowerCase() === 'path';

let s3 = (BUCKET && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY)
  ? new S3Client({
      region: process.env.AWS_DEFAULT_REGION || process.env.AWS_REGION,
      endpoint: process.env.AWS_ENDPOINT_URL,
      forcePathStyle: FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    })
  : null;

// Single manifest for both archived sources - each line identifies which
// source file it's for. S3-compatible storage has no native append, so
// "appending a line" means read-modify-write the whole object; this app's
// scrape runs on a single instance on a fixed interval, so the resulting
// race window (two concurrent writers clobbering each other's line) is a
// theoretical, low-consequence gap - worst case a duplicate re-archive
// next run, never data loss of an already-archived PDF - not worth the
// added complexity of conditional/optimistic-concurrency writes here.
const MANIFEST_KEY = 'mason/manifest.ndjson';

if (!s3) {
  console.warn('PDF archive disabled: bucket env vars (AWS_S3_BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) are not all set');
}

// archiveRawPdf is called from the scrape loop AND from page-view handlers
// (/api/deepstats, /api/roster.csv), so several calls routinely overlap.
// Without serialization two overlapping calls both read the same manifest,
// both see "changed", and both upload - and the second manifest write
// clobbers the first's line, so the next call re-archives yet again. Chaining
// every call onto one promise makes the read-check-write sequence atomic
// within this (single) instance.
let archiveQueue = Promise.resolve();

// Last hash archived (or seen already archived) per source file. Lets the
// common unchanged case return without any bucket round trip.
const lastHashByFile = new Map();

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readManifestLines() {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: MANIFEST_KEY }));
    const body = await streamToBuffer(res.Body);
    return body.toString('utf-8').split('\n').filter(Boolean);
  } catch (e) {
    if (e.name === 'NoSuchKey') return [];
    throw e;
  }
}

function utcTimestamp() {
  // Compact ISO 8601 (no separators) - unambiguous, S3/URL-safe, and
  // sortable lexicographically within a filename's own prefix.
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Archives raw, unparsed PDF bytes to the connected Railway Storage Bucket,
 * but only when their SHA-256 differs from the last archived copy of the
 * same source file (per the manifest). Never throws: archiving is a
 * best-effort side channel and must never break the scrape it's attached to.
 *
 * @param {Buffer} buffer - the exact bytes fetched, before any parsing
 * @param {string} sourceUrl - the URL the bytes were fetched from
 * @param {Response} [response] - the fetch Response, for its Last-Modified header
 */
function archiveRawPdf(buffer, sourceUrl, response) {
  const run = archiveQueue.then(() => archiveRawPdfNow(buffer, sourceUrl, response));
  archiveQueue = run; // archiveRawPdfNow never rejects
  return run;
}

async function archiveRawPdfNow(buffer, sourceUrl, response) {
  if (!s3) return; // no bucket connected - see startup warning above
  try {
    const filename = sourceUrl.split('/').pop();
    const base = filename.replace(/\.pdf$/i, '');
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    if (lastHashByFile.get(filename) === sha256) return; // unchanged, no bucket call needed

    const lines = await readManifestLines();
    let lastHashForFile = null;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.file === filename) lastHashForFile = entry.sha256;
      } catch (_) { /* skip a malformed manifest line rather than fail archiving */ }
    }
    if (lastHashForFile === sha256) {
      lastHashByFile.set(filename, sha256);
      return; // unchanged since last archive
    }

    const key = `mason/${base}/${utcTimestamp()}_${sha256.slice(0, 12)}.pdf`;

    await s3.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: buffer,
      ContentType: 'application/pdf',
    }));

    const manifestLine = JSON.stringify({
      file: filename,
      fetchedAt: new Date().toISOString(),
      sourceUrl,
      sha256,
      byteSize: buffer.length,
      lastModified: response?.headers?.get?.('last-modified') || null,
      key,
    });
    await s3.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: MANIFEST_KEY,
      Body: [...lines, manifestLine].join('\n') + '\n',
      ContentType: 'application/x-ndjson',
    }));
    lastHashByFile.set(filename, sha256);
    console.log(`PDF archived: ${key} (${buffer.length} bytes)`);
  } catch (e) {
    console.error('PDF archive error (non-fatal, scrape continues):', e.message);
  }
}

/**
 * Lists archived copies of one source file (e.g. "incustdy.pdf") from the
 * manifest, oldest first. Throws when no bucket is connected, since callers
 * reading the archive (unlike archiveRawPdf) can't do anything useful
 * without one.
 * @param {string} filename
 * @returns {Promise<Array<{key: string, fetchedAt: string}>>}
 */
async function listArchivedPdfs(filename) {
  if (!s3) throw new Error('No storage bucket connected');
  const entries = [];
  for (const line of await readManifestLines()) {
    try {
      const entry = JSON.parse(line);
      if (entry.file === filename && entry.key) entries.push({ key: entry.key, fetchedAt: entry.fetchedAt });
    } catch (_) { /* skip a malformed manifest line */ }
  }
  return entries;
}

/** Fetches one archived PDF's raw bytes by its bucket key. */
async function fetchArchivedPdf(key) {
  if (!s3) throw new Error('No storage bucket connected');
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return streamToBuffer(res.Body);
}

// Test hook: swap in a fake S3 client and reset the in-memory hash cache.
function _setS3ForTest(client) {
  s3 = client;
  lastHashByFile.clear();
}

export { archiveRawPdf, listArchivedPdfs, fetchArchivedPdf, _setS3ForTest };
