const express = require('express');
require('dotenv').config();
const crypto = require('node:crypto');
const path = require('node:path');

const app = express();
const port = Number(process.env.PORT) || 3000;
const baseUrl = (process.env.BASE_URL || '').replace(/\/+$/, '');
const usePostgres = Boolean(process.env.DATABASE_URL);
let store;
let databaseReady = Promise.resolve();

if (usePostgres) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
  databaseReady = pool.query(`
    CREATE TABLE IF NOT EXISTS links (
      code TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS clicks (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      code TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE,
      clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      referrer TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS clicks_code_time ON clicks(code, clicked_at);
  `).then(() => {
    store = {
      async getLink(code) {
        const result = await pool.query('SELECT code, url, created_at FROM links WHERE code = $1', [code]);
        return result.rows[0];
      },
      async insertLink(code, url) {
        await pool.query('INSERT INTO links (code, url) VALUES ($1, $2)', [code, url]);
      },
      async listLinks() {
        const result = await pool.query(`SELECT l.code, l.url, l.created_at AS "createdAt", COUNT(c.id)::integer AS clicks
          FROM links l LEFT JOIN clicks c ON c.code = l.code
          GROUP BY l.code ORDER BY l.created_at DESC`);
        return result.rows;
      },
      async dailyClicks(code) {
        const result = await pool.query(`SELECT TO_CHAR(clicked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
          COUNT(*)::integer AS clicks FROM clicks
          WHERE code = $1 AND clicked_at >= (CURRENT_DATE - INTERVAL '6 days')
            AND clicked_at < (CURRENT_DATE + INTERVAL '1 day')
          GROUP BY day ORDER BY day`, [code]);
        return result.rows;
      },
      async topReferrers(code) {
        const result = await pool.query(`SELECT COALESCE(NULLIF(referrer, ''), 'Direct / unknown') AS referrer,
          COUNT(*)::integer AS clicks FROM clicks WHERE code = $1
          GROUP BY COALESCE(NULLIF(referrer, ''), 'Direct / unknown')
          ORDER BY clicks DESC LIMIT 5`, [code]);
        return result.rows;
      },
      async userAgents(code) {
        const result = await pool.query('SELECT user_agent FROM clicks WHERE code = $1', [code]);
        return result.rows;
      },
      async recordClick(code, referrer, userAgent) {
        await pool.query('INSERT INTO clicks (code, referrer, user_agent) VALUES ($1, $2, $3)', [code, referrer, userAgent]);
      },
      async deleteLink(code) {
        const result = await pool.query('DELETE FROM links WHERE code = $1', [code]);
        return result.rowCount;
      }
    };
  });
} else {
  const Database = require('better-sqlite3');
  const sqlite = new Database(process.env.DATABASE_PATH || path.join(__dirname, 'links.db'));
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(`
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
  store = {
    async getLink(code) { return sqlite.prepare('SELECT code, url, created_at FROM links WHERE code = ?').get(code); },
    async insertLink(code, url) { sqlite.prepare('INSERT INTO links (code, url) VALUES (?, ?)').run(code, url); },
    async listLinks() {
      return sqlite.prepare(`SELECT l.code, l.url, l.created_at AS createdAt, COUNT(c.id) AS clicks
        FROM links l LEFT JOIN clicks c ON c.code = l.code
        GROUP BY l.code ORDER BY l.created_at DESC`).all();
    },
    async dailyClicks(code) {
      return sqlite.prepare(`SELECT date(clicked_at) AS day, COUNT(*) AS clicks FROM clicks
        WHERE code = ? AND date(clicked_at) >= date('now', '-6 days') AND date(clicked_at) <= date('now')
        GROUP BY date(clicked_at)`).all(code);
    },
    async topReferrers(code) {
      return sqlite.prepare(`SELECT COALESCE(NULLIF(referrer, ''), 'Direct / unknown') AS referrer,
        COUNT(*) AS clicks FROM clicks WHERE code = ? GROUP BY COALESCE(NULLIF(referrer, ''), 'Direct / unknown')
        ORDER BY clicks DESC LIMIT 5`).all(code);
    },
    async userAgents(code) { return sqlite.prepare('SELECT user_agent FROM clicks WHERE code = ?').all(code); },
    async recordClick(code, referrer, userAgent) {
      sqlite.prepare('INSERT INTO clicks (code, referrer, user_agent) VALUES (?, ?, ?)').run(code, referrer, userAgent);
    },
    async deleteLink(code) { return sqlite.prepare('DELETE FROM links WHERE code = ?').run(code).changes; }
  };
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(async (req, res, next) => {
  try { await databaseReady; next(); } catch (error) { next(error); }
});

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

app.post('/api/links', async (req, res, next) => {
  try {
    const url = validUrl(req.body?.url);
    if (!url) return res.status(400).json({ error: 'Enter a valid http or https URL.' });
    const customCode = req.body?.customCode;
    if (customCode !== undefined && (typeof customCode !== 'string' || !codePattern.test(customCode))) {
      return res.status(400).json({ error: 'Custom aliases must be 1–32 letters or numbers.' });
    }
    let code = customCode;
    if (code) {
      if (await store.getLink(code)) return res.status(409).json({ error: 'That alias is already taken.' });
    } else {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = makeCode();
        if (!(await store.getLink(candidate))) { code = candidate; break; }
      }
      if (!code) return res.status(503).json({ error: 'Could not generate a link. Please try again.' });
    }
    try { await store.insertLink(code, url); }
    catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || error.code === '23505')
        return res.status(409).json({ error: 'That alias is already taken.' });
      throw error;
    }
    res.status(201).json({ code, url, shortUrl: shortUrl(req, code) });
  } catch (error) { next(error); }
});

app.get('/api/links', async (req, res, next) => {
  try {
    const rows = await store.listLinks();
    res.json(rows.map(row => ({ ...row, shortUrl: shortUrl(req, row.code) })));
  } catch (error) { next(error); }
});

app.get('/api/links/:code/stats', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!(await store.getLink(code))) return res.status(404).json({ error: 'Link not found.' });
    const dailyRows = await store.dailyClicks(code);
    const dailyMap = new Map(dailyRows.map(row => [row.day, row.clicks]));
    const days = Array.from({ length: 7 }, (_, i) => {
      const day = new Date(); day.setUTCHours(0, 0, 0, 0); day.setUTCDate(day.getUTCDate() - (6 - i));
      const key = day.toISOString().slice(0, 10);
      return { date: key, clicks: dailyMap.get(key) || 0 };
    });
    const referrers = await store.topReferrers(code);
    const agents = await store.userAgents(code);
    const devices = { mobile: 0, desktop: 0 };
    for (const row of agents) {
      if (/mobile|android|iphone|ipad|ipod|windows phone/i.test(row.user_agent || '')) devices.mobile += 1;
      else devices.desktop += 1;
    }
    res.json({ code, days, referrers, devices, totalClicks: agents.length });
  } catch (error) { next(error); }
});

app.delete('/api/links/:code', async (req, res, next) => {
  try {
    if (!(await store.deleteLink(req.params.code))) return res.status(404).json({ error: 'Link not found.' });
    res.status(204).end();
  } catch (error) { next(error); }
});

app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/:code', async (req, res, next) => {
  try {
    if (!codePattern.test(req.params.code)) return next();
    const link = await store.getLink(req.params.code);
    if (!link) return res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
    await store.recordClick(link.code, req.get('referer') || null, req.get('user-agent') || null);
    res.redirect(302, link.url);
  } catch (error) { next(error); }
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong.' });
});

app.listen(port, () => console.log(`Briefly listening on http://localhost:${port}`));
