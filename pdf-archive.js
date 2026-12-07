import crypto from 'crypto';
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';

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
// Last Pacific calendar day each source file was archived on (see below).
const lastDayByFile = new Map();

// The county regenerates these PDFs constantly and embeds a few bytes that
// change every time (5 of 115,366 in the roster), so a byte-hash check alone
// archives a "new" copy on every scrape. The archive keeps ONE copy per
// source file per Pacific calendar day instead; the hash check only
// remains as a cheap guard against re-archiving an unchanged file.
const pacificDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(d);
const keyTimestampToDate = ts => new Date(`${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(9, 11)}:${ts.slice(11, 13)}:${ts.slice(13, 15)}Z`);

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

    const today = pacificDay(new Date());
    if (lastDayByFile.get(filename) === today) return; // already archived today, no bucket call needed
    if (lastHashByFile.get(filename) === sha256) return; // unchanged, no bucket call needed

    const lines = await readManifestLines();
    let lastHashForFile = null;
    let lastFetchedAt = null;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.file === filename) { lastHashForFile = entry.sha256; lastFetchedAt = entry.fetchedAt; }
      } catch (_) { /* skip a malformed manifest line rather than fail archiving */ }
    }
    if (lastFetchedAt && pacificDay(new Date(lastFetchedAt)) === today) {
      lastDayByFile.set(filename, today);
      return; // one copy per day: today's is already in the bucket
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
    lastDayByFile.set(filename, today);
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
  const seen = new Set(); // dedupeArchivedPdfs can leave several manifest lines pointing at one kept key
  for (const line of await readManifestLines()) {
    try {
      const entry = JSON.parse(line);
      if (entry.file === filename && entry.key && !seen.has(entry.key)) {
        seen.add(entry.key);
        entries.push({ key: entry.key, fetchedAt: entry.fetchedAt });
      }
    } catch (_) { /* skip a malformed manifest line */ }
  }
  return entries;
}

// Archived keys look like mason/<base>/<timestamp>_<sha256 first 12>.pdf.
const ARCHIVE_KEY_RE = /^mason\/([^/]+)\/(\d{8}T\d{6}Z)_([0-9a-f]{12})\.pdf$/;

async function listAllArchiveObjects() {
  const objects = [];
  let token;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: 'mason/', ContinuationToken: token }));
    for (const o of res.Contents || []) objects.push({ key: o.Key, size: o.Size });
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return objects;
}

/**
 * Trims the archive to one PDF per source file per Pacific calendar day,
 * keeping the earliest copy of each day. Only keys matching the archive
 * naming pattern are ever considered, so the manifest and anything else in
 * the bucket are never deleted.
 *
 * The manifest is rewritten BEFORE anything is deleted: lines pointing at a
 * doomed copy are dropped, except each file's last line, which is repointed
 * to that day's kept copy so the "already archived today" check keeps working.
 * If the delete step then fails, the worst case is orphaned copies, never a
 * manifest entry pointing at nothing.
 *
 * Runs through the same queue as archiveRawPdf so it can't interleave with
 * an archive write. dryRun (default) only reports.
 */
function dedupeArchivedPdfs({ dryRun = true } = {}) {
  const run = archiveQueue.then(() => dedupeNow(dryRun));
  archiveQueue = run.catch(() => {});
  return run;
}

async function dedupeNow(dryRun) {
  if (!s3) throw new Error('No storage bucket connected');
  const objects = await listAllArchiveObjects();

  const groups = new Map(); // base|pacific day -> [{key, size}]
  let unrecognized = 0;
  let totalBytes = 0;
  for (const o of objects) {
    const m = o.key.match(ARCHIVE_KEY_RE);
    if (!m) { if (o.key !== MANIFEST_KEY) unrecognized++; continue; }
    totalBytes += o.size;
    const gk = `${m[1]}|${pacificDay(keyTimestampToDate(m[2]))}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(o);
  }

  const keepFor = new Map(); // doomed key -> kept key
  let bytesFreed = 0;
  let totalPdfs = 0;
  for (const list of groups.values()) {
    totalPdfs += list.length;
    list.sort((a, b) => (a.key < b.key ? -1 : 1)); // timestamp is in the key, so this is oldest first
    for (const dup of list.slice(1)) {
      keepFor.set(dup.key, list[0].key);
      bytesFreed += dup.size;
    }
  }

  const perSource = {};
  for (const gk of groups.keys()) {
    const [base, day] = gk.split('|');
    const e = perSource[base] ||= { days: 0, firstDay: day, lastDay: day, monthsSeen: {} };
    e.days++;
    if (day < e.firstDay) e.firstDay = day;
    if (day > e.lastDay) e.lastDay = day;
    e.monthsSeen[day.slice(0, 7)] = (e.monthsSeen[day.slice(0, 7)] || 0) + 1;
  }

  const mb = n => Math.round(n / 1048576 * 10) / 10;
  const summary = {
    perSource,
    dryRun,
    totalPdfs,
    totalMb: mb(totalBytes),
    keptPdfs: groups.size,
    duplicatesToDelete: keepFor.size,
    mbFreed: mb(bytesFreed),
    unrecognizedObjectsLeftAlone: unrecognized,
  };
  if (dryRun || keepFor.size === 0) return summary;

  const parsed = (await readManifestLines()).map(line => {
    try { return { line, entry: JSON.parse(line) }; } catch (_) { return { line, entry: null }; }
  });
  const lastIndexForFile = new Map();
  parsed.forEach((p, i) => { if (p.entry?.file) lastIndexForFile.set(p.entry.file, i); });
  const rewritten = [];
  parsed.forEach((p, i) => {
    const doomed = p.entry && keepFor.has(p.entry.key);
    if (!doomed) return rewritten.push(p.line);
    if (lastIndexForFile.get(p.entry.file) === i) rewritten.push(JSON.stringify({ ...p.entry, key: keepFor.get(p.entry.key) }));
  });
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: MANIFEST_KEY,
    Body: rewritten.join('\n') + '\n',
    ContentType: 'application/x-ndjson',
  }));

  const doomed = [...keepFor.keys()];
  let deleted = 0;
  const errors = [];
  for (let i = 0; i < doomed.length; i += 1000) {
    const chunk = doomed.slice(i, i + 1000);
    const res = await s3.send(new DeleteObjectsCommand({
      Bucket: BUCKET,
      Delete: { Objects: chunk.map(Key => ({ Key })), Quiet: true },
    }));
    errors.push(...(res.Errors || []).map(e => `${e.Key}: ${e.Message}`));
    deleted += chunk.length - (res.Errors || []).length;
  }
  return { ...summary, deleted, errors };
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
  lastDayByFile.clear();
}

export { archiveRawPdf, listArchivedPdfs, fetchArchivedPdf, dedupeArchivedPdfs, _setS3ForTest };
