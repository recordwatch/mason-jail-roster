import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { gaHead } from '../analytics.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'stays');

// Washington Jail Statistics (page at /stays): a fixed snapshot built from the combined county
// database. data.json holds totals plus one row per stay with no names or
// dates, so unlike the roster pages it is safe to index and share.
export function createStaysRouter() {
  const router = express.Router();
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8').replace('<!--GA-->', () => gaHead('stays'));
  router.get('/stays', (req, res) => res.type('html').send(html));
  router.use('/stays', express.static(DIR, { index: false, redirect: false, maxAge: '1h' }));
  return router;
}
