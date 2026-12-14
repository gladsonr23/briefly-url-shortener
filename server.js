const express = require('express');
const Database = require('better-sqlite3');
require('dotenv').config();
const crypto = require('node:crypto');
const path = require('node:path');

const app = express();
const port = Number(process.env.PORT) || 3000;
const baseUrl = (process.env.BASE_URL || '').replace(/\/+$/, '');
const db = new Database(process.env.DATABASE_PATH || path.join(__dirname, 'links.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS links (
    code TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE,
    clicked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    referrer TEXT,
    user_agent TEXT
  );
  CREATE INDEX IF NOT EXISTS clicks_code_time ON clicks(code, clicked_at);
`);
db.pragma('foreign_keys = ON');

app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Simple per-IP fixed-window limiter: 10 link creations per 15 minutes.
const windows = new Map();
const RATE_LIMIT = 10;
const WINDOW_MS = 15 * 60 * 1000;
app.use('/api/links', (req, res, next) => {
  if (req.method !== 'POST') return next();
  const now = Date.now();
  const key = req.ip;
  let window = windows.get(key);
  if (!window || now >= window.until) window = { count: 0, until: now + WINDOW_MS };
  window.count += 1;
  windows.set(key, window);
  res.set('RateLimit-Limit', String(RATE_LIMIT));
  res.set('RateLimit-Remaining', String(Math.max(0, RATE_LIMIT - window.count)));
  if (window.count > RATE_LIMIT) {
    res.set('Retry-After', String(Math.ceil((window.until - now) / 1000)));
    return res.status(429).json({ error: 'Too many links created. Try again in a few minutes.' });
  }
  if (windows.size > 10000) for (const [ip, value] of windows) if (now >= value.until) windows.delete(ip);
  next();
});

const selectLink = db.prepare('SELECT code, url, created_at FROM links WHERE code = ?');
const insertLink = db.prepare('INSERT INTO links (code, url) VALUES (?, ?)');
const codePattern = /^[A-Za-z0-9]{1,32}$/;
function makeCode() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.randomBytes(6), byte => alphabet[byte % alphabet.length]).join('');
}
function shortUrl(req, code) { return `${baseUrl || `${req.protocol}://${req.get('host')}`}/${code}`; }
function validUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch { return null; }
}

app.post('/api/links', (req, res) => {
  const url = validUrl(req.body?.url);
  if (!url) return res.status(400).json({ error: 'Enter a valid http or https URL.' });
  const customCode = req.body?.customCode;
  if (customCode !== undefined && (typeof customCode !== 'string' || !codePattern.test(customCode))) {
    return res.status(400).json({ error: 'Custom aliases must be 1–32 letters or numbers.' });
  }
  let code = customCode;
  if (code) {
    if (selectLink.get(code)) return res.status(409).json({ error: 'That alias is already taken.' });
  } else {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = makeCode();
      if (!selectLink.get(candidate)) { code = candidate; break; }
    }
    if (!code) return res.status(503).json({ error: 'Could not generate a link. Please try again.' });
  }
  try {
    insertLink.run(code, url);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || error.code === 'SQLITE_CONSTRAINT_UNIQUE')
      return res.status(409).json({ error: 'That alias is already taken.' });
    throw error;
  }
  res.status(201).json({ code, url, shortUrl: shortUrl(req, code) });
});

app.get('/api/links', (req, res) => {
  const rows = db.prepare(`SELECT l.code, l.url, l.created_at AS createdAt, COUNT(c.id) AS clicks
    FROM links l LEFT JOIN clicks c ON c.code = l.code
    GROUP BY l.code ORDER BY l.created_at DESC`).all();
  res.json(rows.map(row => ({ ...row, shortUrl: shortUrl(req, row.code) })));
});

app.get('/api/links/:code/stats', (req, res) => {
  const { code } = req.params;
  if (!selectLink.get(code)) return res.status(404).json({ error: 'Link not found.' });
  const dailyRows = db.prepare(`SELECT date(clicked_at) AS day, COUNT(*) AS clicks FROM clicks
    WHERE code = ? AND date(clicked_at) >= date('now', '-6 days') AND date(clicked_at) <= date('now')
    GROUP BY date(clicked_at)`).all(code);
  const dailyMap = new Map(dailyRows.map(row => [row.day, row.clicks]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(); day.setUTCHours(0, 0, 0, 0); day.setUTCDate(day.getUTCDate() - (6 - i));
    const key = day.toISOString().slice(0, 10);
    return { date: key, clicks: dailyMap.get(key) || 0 };
  });
  const referrers = db.prepare(`SELECT COALESCE(NULLIF(referrer, ''), 'Direct / unknown') AS referrer,
    COUNT(*) AS clicks FROM clicks WHERE code = ? GROUP BY COALESCE(NULLIF(referrer, ''), 'Direct / unknown')
    ORDER BY clicks DESC LIMIT 5`).all(code);
  const agents = db.prepare('SELECT user_agent FROM clicks WHERE code = ?').all(code);
  const devices = { mobile: 0, desktop: 0 };
  for (const row of agents) {
    if (/mobile|android|iphone|ipad|ipod|windows phone/i.test(row.user_agent || '')) devices.mobile += 1;
    else devices.desktop += 1;
  }
  res.json({ code, days, referrers, devices, totalClicks: agents.length });
});

app.delete('/api/links/:code', (req, res) => {
  const result = db.prepare('DELETE FROM links WHERE code = ?').run(req.params.code);
  if (!result.changes) return res.status(404).json({ error: 'Link not found.' });
  res.status(204).end();
});

app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/:code', (req, res, next) => {
  if (!codePattern.test(req.params.code)) return next();
  const link = selectLink.get(req.params.code);
  if (!link) return res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
  db.prepare('INSERT INTO clicks (code, referrer, user_agent) VALUES (?, ?, ?)')
    .run(link.code, req.get('referer') || null, req.get('user-agent') || null);
  res.redirect(302, link.url);
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong.' });
});

app.listen(port, () => console.log(`Linklet listening on http://localhost:${port}`));
