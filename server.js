const express = require('express');
const helmet = require('helmet');
require('dotenv').config();
const crypto = require('node:crypto');
const path = require('node:path');

const app = express();
const port = Number(process.env.PORT) || 3000;
const baseUrl = (process.env.BASE_URL || '').replace(/\/+$/, '');
const usePostgres = Boolean(process.env.DATABASE_URL);
const isProduction = process.env.NODE_ENV === 'production';
let store;
let databaseReady = Promise.resolve();

function trustProxySetting() {
  const setting = process.env.TRUST_PROXY;
  if (setting === undefined || setting.trim() === '') return isProduction ? 1 : false;
  const value = setting.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value.split(',').map(item => item.trim()).filter(Boolean);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function safeStringEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  return crypto.timingSafeEqual(sha256(left), sha256(right));
}

function validOwnerKey(value) {
  return typeof value === 'string' && value.length >= 32 && /^[\da-f]+$/i.test(value);
}

function ownerHashMatches(ownerHash, presentedHash) {
  if (typeof ownerHash !== 'string' || !/^[\da-f]{64}$/i.test(ownerHash)) return false;
  const stored = Buffer.from(ownerHash, 'hex');
  return stored.length === presentedHash.length && crypto.timingSafeEqual(stored, presentedHash);
}

function hasAdminAccess(req) {
  const token = process.env.ADMIN_TOKEN;
  const presented = req.get('x-admin-token');
  return Boolean(token && presented && safeStringEqual(presented, token));
}

function requireOwnerKey(req, res, next) {
  const key = req.get('x-owner-key');
  if (!validOwnerKey(key)) return res.status(401).json({ error: 'A valid owner key is required.' });
  req.ownerHash = sha256(key).toString('hex');
  req.isAdmin = false;
  next();
}

function requireLinkAccess(req, res, next) {
  if (hasAdminAccess(req)) {
    req.ownerHash = null;
    req.isAdmin = true;
    return next();
  }
  const key = req.get('x-owner-key');
  if (!validOwnerKey(key)) return res.status(401).json({ error: 'A valid owner key is required.' });
  req.ownerHash = sha256(key).toString('hex');
  req.isAdmin = false;
  next();
}

function canAccessLink(req, link) {
  return Boolean(link && (req.isAdmin || ownerHashMatches(link.owner_hash, Buffer.from(req.ownerHash, 'hex'))));
}

if (usePostgres) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
  databaseReady = pool.query(`
    CREATE TABLE IF NOT EXISTS links (
      code TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      owner_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS clicks (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      code TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE,
      clicked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      referrer TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS clicks_code_time ON clicks(code, clicked_at);
  `).then(() => pool.query('ALTER TABLE links ADD COLUMN IF NOT EXISTS owner_hash TEXT')).then(() => {
    store = {
      async getLink(code) {
        const result = await pool.query('SELECT code, url, created_at, owner_hash FROM links WHERE code = $1', [code]);
        return result.rows[0];
      },
      async insertLink(code, url, ownerHash) {
        await pool.query('INSERT INTO links (code, url, owner_hash) VALUES ($1, $2, $3)', [code, url, ownerHash]);
      },
      async listLinks(ownerHash, isAdmin) {
        const result = await pool.query(`SELECT l.code, l.url, l.owner_hash, l.created_at AS "createdAt", COUNT(c.id)::integer AS clicks
          FROM links l LEFT JOIN clicks c ON c.code = l.code
          WHERE $1::boolean OR l.owner_hash = $2
          GROUP BY l.code ORDER BY l.created_at DESC`, [isAdmin, ownerHash]);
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
      async deleteLink(code, ownerHash, isAdmin) {
        const result = await pool.query('DELETE FROM links WHERE code = $1 AND ($2::boolean OR owner_hash = $3)', [code, isAdmin, ownerHash]);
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
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      owner_hash TEXT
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
  const migrateOwnerHash = sqlite.transaction(() => {
    const linkColumns = sqlite.prepare('PRAGMA table_info(links)').all();
    if (!linkColumns.some(column => column.name === 'owner_hash')) sqlite.exec('ALTER TABLE links ADD COLUMN owner_hash TEXT');
  });
  migrateOwnerHash.immediate();
  store = {
    async getLink(code) { return sqlite.prepare('SELECT code, url, created_at, owner_hash FROM links WHERE code = ?').get(code); },
    async insertLink(code, url, ownerHash) { sqlite.prepare('INSERT INTO links (code, url, owner_hash) VALUES (?, ?, ?)').run(code, url, ownerHash); },
    async listLinks(ownerHash, isAdmin) {
      return sqlite.prepare(`SELECT l.code, l.url, l.owner_hash, l.created_at AS createdAt, COUNT(c.id) AS clicks
        FROM links l LEFT JOIN clicks c ON c.code = l.code
        WHERE ? = 1 OR l.owner_hash = ?
        GROUP BY l.code ORDER BY l.created_at DESC`).all(Number(isAdmin), ownerHash);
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
    async deleteLink(code, ownerHash, isAdmin) {
      return sqlite.prepare('DELETE FROM links WHERE code = ? AND (? = 1 OR owner_hash = ?)').run(code, Number(isAdmin), ownerHash).changes;
    }
  };
}

app.disable('x-powered-by');
app.set('trust proxy', trustProxySetting());
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      'upgrade-insecure-requests': isProduction ? [] : null
    }
  }
}));
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(async (req, res, next) => {
  try { await databaseReady; next(); } catch (error) { next(error); }
});

function rateLimiter({ limit, windowMs, message }) {
  const windows = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip;
    let window = windows.get(key);
    if (!window || now >= window.until) window = { count: 0, until: now + windowMs };
    window.count += 1;
    windows.set(key, window);
    res.set('RateLimit-Limit', String(limit));
    res.set('RateLimit-Remaining', String(Math.max(0, limit - window.count)));
    res.set('RateLimit-Reset', String(Math.ceil((window.until - now) / 1000)));
    if (window.count > limit) {
      res.set('Retry-After', String(Math.ceil((window.until - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    if (windows.size > 10000) {
      for (const [ip, value] of windows) if (now >= value.until) windows.delete(ip);
    }
    next();
  };
}

const createRateLimit = rateLimiter({ limit: 10, windowMs: 15 * 60 * 1000, message: 'Too many link creation requests. Try again later.' });
const apiRateLimit = rateLimiter({ limit: 60, windowMs: 60 * 1000, message: 'Too many API requests. Try again shortly.' });
app.use('/api', (req, res, next) => {
  if (req.method === 'POST' && req.path === '/links') return next();
  apiRateLimit(req, res, next);
});

const codePattern = /^[A-Za-z0-9]{1,32}$/;
const reservedCodes = new Set(['api', 'dashboard', 'admin', 'static', 'assets', 'favicon.ico', 'robots.txt']);
function makeCode() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.randomBytes(6), byte => alphabet[byte % alphabet.length]).join('');
}
function shortUrl(req, code) { return `${baseUrl || `${req.protocol}://${req.get('host')}`}/${code}`; }
function serviceHostnames(req) {
  const hostnames = new Set();
  for (const value of [baseUrl, req.get('host') ? `${req.protocol}://${req.get('host')}` : '']) {
    if (!value) continue;
    try { hostnames.add(new URL(value).hostname.toLowerCase()); } catch { /* ignored */ }
  }
  return hostnames;
}

function validUrl(value, req) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (serviceHostnames(req).has(parsed.hostname.toLowerCase())) return null;
    return parsed.href;
  } catch { return null; }
}

function safeReferrer(req) {
  const value = req.get('referer');
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return `${parsed.origin}${parsed.pathname}`.slice(0, 2048);
  } catch { return null; }
}

app.post('/api/links', requireOwnerKey, createRateLimit, async (req, res, next) => {
  try {
    const url = validUrl(req.body?.url, req);
    if (!url) return res.status(400).json({ error: 'Enter a valid http or https URL.' });
    const customCode = req.body?.customCode;
    if (customCode !== undefined && (typeof customCode !== 'string' || !codePattern.test(customCode))) {
      return res.status(400).json({ error: 'Custom aliases must be 1–32 letters or numbers.' });
    }
    if (customCode && reservedCodes.has(customCode.toLowerCase())) {
      return res.status(400).json({ error: 'That alias is reserved.' });
    }
    let code = customCode;
    if (code) {
      if (await store.getLink(code)) return res.status(409).json({ error: 'That alias is already taken.' });
    } else {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = makeCode();
        if (!reservedCodes.has(candidate.toLowerCase()) && !(await store.getLink(candidate))) { code = candidate; break; }
      }
      if (!code) return res.status(503).json({ error: 'Could not generate a link. Please try again.' });
    }
    try { await store.insertLink(code, url, req.ownerHash); }
    catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || error.code === '23505')
        return res.status(409).json({ error: 'That alias is already taken.' });
      throw error;
    }
    res.status(201).json({ code, url, shortUrl: shortUrl(req, code) });
  } catch (error) { next(error); }
});

app.get('/api/links', requireLinkAccess, async (req, res, next) => {
  try {
    const rows = await store.listLinks(req.ownerHash, req.isAdmin);
    const presentedHash = req.isAdmin ? null : Buffer.from(req.ownerHash, 'hex');
    res.json(rows.filter(row => req.isAdmin || ownerHashMatches(row.owner_hash, presentedHash))
      .map(({ owner_hash, ...row }) => ({ ...row, shortUrl: shortUrl(req, row.code) })));
  } catch (error) { next(error); }
});

app.get('/api/links/:code/stats', requireLinkAccess, async (req, res, next) => {
  try {
    const { code } = req.params;
    const link = await store.getLink(code);
    if (!canAccessLink(req, link)) return res.status(404).json({ error: 'Link not found.' });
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

app.delete('/api/links/:code', requireLinkAccess, async (req, res, next) => {
  try {
    const link = await store.getLink(req.params.code);
    if (!canAccessLink(req, link)) return res.status(404).json({ error: 'Link not found.' });
    if (!(await store.deleteLink(req.params.code, req.ownerHash, req.isAdmin))) return res.status(404).json({ error: 'Link not found.' });
    res.status(204).end();
  } catch (error) { next(error); }
});

app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/:code', async (req, res, next) => {
  try {
    if (!codePattern.test(req.params.code)) return next();
    const link = await store.getLink(req.params.code);
    if (!link) return res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
    const userAgent = (req.get('user-agent') || '').slice(0, 300) || null;
    await store.recordClick(link.code, safeReferrer(req), userAgent);
    res.redirect(302, link.url);
  } catch (error) { next(error); }
});

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong.' });
});

if (isProduction && !process.env.ADMIN_TOKEN) console.warn('ADMIN_TOKEN is unset; admin access is disabled.');
app.listen(port, () => console.log(`Briefly listening on http://localhost:${port}`));
