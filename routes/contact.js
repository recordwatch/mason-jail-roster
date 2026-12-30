import express from 'express';
import fs from 'fs';
import { RESEND_API_KEY, CONTACT_TO, CONTACT_FROM, CONTACT_LOG_FILE } from '../config.js';
import { gaHead } from '../analytics.js';
import { BASE_CSS, GRAY_LIGHT_CSS, THEME_HEAD_SCRIPT, renderMasthead, todayLinePST } from '../page-chrome.js';

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MAX_NAME = 100;
const MAX_EMAIL = 200;
const MIN_MESSAGE = 10;
const MAX_MESSAGE = 5000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Name and email are optional: people writing about their own booking record
// may not want to identify themselves, and a blank email just means no reply.
export function validateContact(body) {
  const name = String(body?.name ?? '').trim();
  const email = String(body?.email ?? '').trim();
  const message = String(body?.message ?? '').trim();
  const values = { name, email, message };

  if (name.length > MAX_NAME) return { error: `Name must be ${MAX_NAME} characters or fewer.`, values };
  if (email && (email.length > MAX_EMAIL || !EMAIL_RE.test(email))) return { error: 'That email address doesn\'t look right.', values };
  if (message.length < MIN_MESSAGE) return { error: 'Please write a message (at least a few words).', values };
  if (message.length > MAX_MESSAGE) return { error: `Message must be ${MAX_MESSAGE.toLocaleString()} characters or fewer.`, values };
  return { values };
}

// Fixed-window per-IP limit, in memory. Resets on restart, which is fine for
// a soft spam brake on a site this size.
export function createRateLimiter({ windowMs, max }) {
  const hits = new Map(); // ip -> { count, resetAt }
  return function isLimited(ip, now = Date.now()) {
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const entry = hits.get(ip) ?? { count: 0, resetAt: now + windowMs };
    entry.count++;
    hits.set(ip, entry);
    return entry.count > max;
  };
}

// Traffic arrives via Cloudflare → Railway, so req.ip is a proxy address.
// CF-Connecting-IP can be spoofed by anyone hitting the Railway URL directly,
// which only matters for the rate limit — acceptable for a soft brake.
function clientIp(req) {
  return req.get('cf-connecting-ip') || req.ip;
}

export async function sendViaResend({ name, email, message }) {
  if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY not configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: CONTACT_FROM,
      to: [CONTACT_TO],
      subject: `wajaildata.org contact${name ? ` from ${name}` : ''}`,
      text: `Name: ${name || '(not given)'}\nEmail: ${email || '(not given)'}\n\n${message}`,
      ...(email ? { reply_to: email } : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

export function readContactLog(logFile = CONTACT_LOG_FILE) {
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

export function renderContactPage({ error = '', sent = false, values = {} } = {}) {
  const v = k => escapeHtml(values[k] ?? '');
  const body = sent
    ? `<div class="notice ok">Thanks — your message was received.</div>
    <a class="back" href="/api/status">← Back to Washington Jail Data</a>`
    : `${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
    <form method="POST" action="/contact">
      <label><span>Name <span class="opt">optional</span></span>
        <input type="text" name="name" maxlength="${MAX_NAME}" autocomplete="name" value="${v('name')}">
      </label>
      <label><span>Email <span class="opt">optional — leave blank if you don't need a reply</span></span>
        <input type="email" name="email" maxlength="${MAX_EMAIL}" autocomplete="email" value="${v('email')}">
      </label>
      <label>Message
        <textarea name="message" rows="8" required minlength="${MIN_MESSAGE}" maxlength="${MAX_MESSAGE}">${v('message')}</textarea>
      </label>
      <div class="hp" aria-hidden="true">
        <label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label>
      </div>
      <button type="submit">Send message</button>
    </form>
    <p class="alt">Or email <a href="mailto:${escapeHtml(CONTACT_TO)}">${escapeHtml(CONTACT_TO)}</a> directly.</p>`;

  return renderShell({
    title: 'Contact',
    intro: 'Questions, corrections, or a jail roster we should be monitoring? Send a note.',
    body,
  });
}

const formatReceived = iso => new Date(iso).toLocaleString('en-US', {
  timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short',
});

// Admin backup view of contact_messages.jsonl, newest first. Email to Proton
// is the main channel; this is for checking what came in when one fails.
export function renderContactMessages(messages) {
  const failed = messages.filter(m => m.emailFailed).length;
  const cards = messages.map(m => `
    <div class="msg${m.emailFailed ? ' failed' : ''}">
      <div class="msg-head">
        <span class="who">${m.name ? escapeHtml(m.name) : '<span class="anon">No name given</span>'}</span>
        <span class="when">${escapeHtml(formatReceived(m.receivedAt))}</span>
      </div>
      <div class="from">${m.email
        ? `<a href="mailto:${escapeHtml(m.email)}">${escapeHtml(m.email)}</a> · <a href="mailto:${escapeHtml(m.email)}?subject=${encodeURIComponent('Re: your message to wajaildata.org')}">Reply</a>`
        : '<span class="anon">No email — can’t reply</span>'}</div>
      ${m.emailFailed ? `<div class="fail-note">Email to Proton failed — this copy is the only one. (${escapeHtml(m.emailFailed)})</div>` : ''}
      <div class="text">${escapeHtml(m.message)}</div>
    </div>`).join('');

  const summary = messages.length === 0
    ? 'No messages yet.'
    : `${messages.length} message${messages.length === 1 ? '' : 's'}, newest first${failed ? ` · <span class="fail-count">${failed} didn’t email</span>` : ' · all emailed to Proton'}.`;

  return renderShell({ title: 'Contact Messages', intro: summary, body: cards, wide: true });
}

function renderShell({ title, intro, body, wide = false }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${gaHead()}
  <title>${title} — Washington Jail Data</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${THEME_HEAD_SCRIPT}
  <style>
    ${BASE_CSS}
    ${GRAY_LIGHT_CSS}
    .wrapper { max-width: ${wide ? 900 : 720}px; }
    .page { padding-top: 32px; max-width: ${wide ? 720 : 560}px; }
    h1 { font-size: 34px; font-weight: 700; line-height: 1.15; color: var(--ink); }
    .intro { margin: 8px 0 20px; font-size: 17px; color: var(--text); }
    form { background: var(--ledger-bg); border: 1px solid var(--ledger-edge); border-radius: 10px; padding: 20px; display: flex; flex-direction: column; gap: 16px; }
    label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
    .opt { margin-left: 6px; font-weight: 400; letter-spacing: 0; text-transform: none; }
    input, textarea { font: 16px Arial, Helvetica, sans-serif; letter-spacing: 0; text-transform: none; color: var(--ink); background: var(--paper); border: 1px solid var(--rule-strong); border-radius: 6px; padding: 10px 12px; width: 100%; min-height: 44px; }
    input:focus, textarea:focus { outline: 2px solid var(--gold); outline-offset: 1px; }
    textarea { resize: vertical; min-height: 9rem; }
    form button { font: 700 14px Arial, Helvetica, sans-serif; letter-spacing: 0.04em; min-height: 44px; padding: 0 20px; background: var(--ink); color: var(--paper); border: 0; border-radius: 4px; cursor: pointer; align-self: flex-start; }
    form button:hover { background: var(--button-hover); }
    form button:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
    .hp { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
    .notice { border-radius: 8px; padding: 14px 18px; margin-bottom: 14px; border: 1px solid; }
    .notice.ok { background: var(--ledger-bg); border-color: var(--ledger-edge); color: var(--ink); }
    .notice.err { background: var(--err-bg); border-color: var(--err-edge); color: var(--err-text); }
    .alt { margin-top: 14px; color: var(--muted); font-size: 15px; }
    .alt a { color: var(--ink); text-decoration: underline; text-decoration-color: var(--gold-light); text-underline-offset: 3px; }
    .back { display: inline-block; margin-top: 8px; font-size: 14px; }
    .msg { background: var(--ledger-bg); border: 1px solid var(--ledger-edge); border-radius: 10px; padding: 16px 20px; margin-bottom: 12px; }
    .msg.failed { border-color: var(--err-edge); }
    .msg-head { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; flex-wrap: wrap; }
    .who { font-size: 16px; font-weight: 700; color: var(--ink); }
    .when { color: var(--muted); white-space: nowrap; font-size: 13px; }
    .from { margin-top: 2px; font-size: 14px; }
    .anon { color: var(--muted); font-style: italic; font-weight: 400; }
    .fail-note { margin-top: 10px; padding: 8px 12px; border-radius: 6px; background: var(--err-bg); color: var(--err-text); font-size: 14px; }
    .fail-count { color: var(--err-text); }
    .text { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--rule); font-size: 16px; line-height: 1.55; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
    @media (max-width: 600px) { h1 { font-size: 28px; } }
  </style>
</head>
<body>
  <div class="wrapper">
    ${renderMasthead({
      dateLeft: todayLinePST(),
      dateRight: '',
      light: true,
      title: 'Washington Jail Data',
      titleHref: '/api/status',
      nav: [{ href: '/api/status#counties', label: 'Counties' }, { href: '/contact', label: 'Contact', current: title === 'Contact' }],
    })}
    <main class="page">
      <h1 class="serif">${title}</h1>
      <p class="intro">${intro}</p>
      ${body}
    </main>
  </div>
</body>
</html>`;
}

export function createContactRouter({
  logFile = CONTACT_LOG_FILE,
  sendEmail = sendViaResend,
  isLimited = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 }),
} = {}) {
  const router = express.Router();

  router.get('/contact', (req, res) => {
    res.send(renderContactPage());
  });

  router.post('/contact', express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
    // Honeypot: real visitors never see the website field. Bots that fill it
    // get the same success page so they don't learn to skip it.
    if (req.body?.website) return res.send(renderContactPage({ sent: true }));

    if (isLimited(clientIp(req))) {
      return res.status(429).send(renderContactPage({ error: 'Too many messages from this connection — please try again later.', values: req.body }));
    }

    const { error, values } = validateContact(req.body);
    if (error) return res.status(400).send(renderContactPage({ error, values }));

    // Log before sending: the file is the record, email is the notification.
    const receivedAt = new Date().toISOString();
    try {
      fs.appendFileSync(logFile, JSON.stringify({ receivedAt, ...values }) + '\n');
    } catch (e) {
      console.error('Failed to log contact message:', e);
    }

    try {
      await sendEmail(values);
    } catch (e) {
      // Already on disk, so the visitor still gets a success page. The
      // failure is logged as its own line so the admin view can flag it.
      console.error('Failed to email contact message:', e.message);
      try {
        fs.appendFileSync(logFile, JSON.stringify({ receivedAt, emailFailed: e.message }) + '\n');
      } catch {}
    }

    res.send(renderContactPage({ sent: true }));
  });

  // Gated by app.use('/api/admin', requireAdminKey) in server.js.
  router.get('/api/admin/contact-messages', (req, res) => {
    const lines = readContactLog(logFile);
    const failures = new Map(lines.filter(e => e.emailFailed).map(e => [e.receivedAt, e.emailFailed]));
    const messages = lines
      .filter(e => e.message)
      .map(e => failures.has(e.receivedAt) ? { ...e, emailFailed: failures.get(e.receivedAt) } : e)
      .reverse();
    if (req.query.format === 'json') return res.json(messages);
    res.send(renderContactMessages(messages));
  });

  return router;
}
