const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const Database = require('better-sqlite3');

const ownerA = 'a'.repeat(64);
const ownerB = 'b'.repeat(64);
const adminToken = 'smoke-test-admin-token';

test('browser API helper stores only the owner key and sends it with requests', async () => {
  const values = new Map([['briefly.browser-links.v1', '[{"code":"old"}]']]);
  const window = {
    localStorage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    crypto: require('node:crypto').webcrypto,
    fetch: async (input, init) => ({ input, init })
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'owner-key.js'), 'utf8');
  vm.runInNewContext(source, { window, Uint8Array, Headers });

  const ownerKey = values.get('briefly_owner_key');
  assert.match(ownerKey, /^[\da-f]{64}$/);
  assert.equal(values.has('briefly.browser-links.v1'), false);
  const response = await window.BrieflyOwner.fetch('/api/links', { headers: { 'Content-Type': 'application/json' } });
  assert.equal(new Headers(response.init.headers).get('x-owner-key'), ownerKey);
});

async function availablePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(`${url}/api/links`);
      if (response.status === 401) return;
    } catch { /* the listener is still starting */ }
    await delay(100);
  }
  throw new Error('Server did not start in time.');
}

test('owner-key API protects links while public redirects and admin access work', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'briefly-security-'));
  const databasePath = path.join(directory, 'test.db');
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Simulate a database created before owner keys existed and preserve a legacy row.
  const legacyDb = new Database(databasePath);
  legacyDb.exec(`
    CREATE TABLE links (
      code TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE,
      clicked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      referrer TEXT,
      user_agent TEXT
    );
  `);
  legacyDb.prepare('INSERT INTO links (code, url) VALUES (?, ?)').run('legacy1', 'https://legacy.example/path');
  legacyDb.close();

  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      TRUST_PROXY: 'false',
      PORT: String(port),
      BASE_URL: baseUrl,
      DATABASE_URL: '',
      DATABASE_PATH: databasePath,
      ADMIN_TOKEN: adminToken
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child);

  const create = (url, code, key) => fetch(`${baseUrl}/api/links`, {
    method: 'POST',
    headers: { ...(key ? { 'X-Owner-Key': key } : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, ...(code ? { customCode: code } : {}) })
  });

  assert.equal((await create('https://example.org/one', 'owner01')).status, 401, 'creating without a key is rejected');
  assert.equal((await create(`${baseUrl}/self`, 'self01', ownerA)).status, 400, 'self-host redirects are rejected');
  assert.equal((await create('https://example.org/reserved', 'dashboard', ownerA)).status, 400, 'reserved aliases are rejected');

  const createdResponse = await create('https://example.org/one', 'owner01', ownerA);
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.code, 'owner01');

  assert.equal((await fetch(`${baseUrl}/api/links`)).status, 401, 'listing without a key is rejected');
  const ownList = await fetch(`${baseUrl}/api/links`, { headers: { 'X-Owner-Key': ownerA } });
  assert.deepEqual((await ownList.json()).map(link => link.code), ['owner01']);
  const otherList = await fetch(`${baseUrl}/api/links`, { headers: { 'X-Owner-Key': ownerB } });
  assert.deepEqual(await otherList.json(), [], 'a different browser key sees no links');

  assert.equal((await fetch(`${baseUrl}/api/links/owner01/stats`, { headers: { 'X-Owner-Key': ownerB } })).status, 404);
  assert.equal((await fetch(`${baseUrl}/api/links/owner01/stats`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/links/owner01`, { method: 'DELETE', headers: { 'X-Owner-Key': ownerB } })).status, 404);

  const redirect = await fetch(`${baseUrl}/owner01`, {
    redirect: 'manual',
    headers: {
      referer: 'https://source.example/article?session=private#section',
      'user-agent': 'U'.repeat(400)
    }
  });
  assert.equal(redirect.status, 302, 'public redirect works without an owner key');
  assert.equal(redirect.headers.get('location'), 'https://example.org/one');

  const inspectDb = new Database(databasePath, { readonly: true });
  const storedLink = inspectDb.prepare('SELECT owner_hash FROM links WHERE code = ?').get('owner01');
  assert.equal(storedLink.owner_hash, require('node:crypto').createHash('sha256').update(ownerA).digest('hex'));
  assert.notEqual(storedLink.owner_hash, ownerA, 'raw owner key is never stored');
  const click = inspectDb.prepare('SELECT referrer, user_agent FROM clicks WHERE code = ?').get('owner01');
  assert.equal(click.referrer, 'https://source.example/article', 'referrer query and fragment are stripped');
  assert.equal(click.user_agent.length, 300, 'user-agent is truncated');
  inspectDb.close();

  const ownerStats = await fetch(`${baseUrl}/api/links/owner01/stats`, { headers: { 'X-Owner-Key': ownerA } });
  assert.equal(ownerStats.status, 200);
  assert.equal((await ownerStats.json()).totalClicks, 1);

  const secondCreate = await create('https://example.org/two', 'owner02', ownerB);
  assert.equal(secondCreate.status, 201);
  const minimumKeyCreate = await create('https://example.org/minimum-key', 'min001', 'd'.repeat(32));
  assert.equal(minimumKeyCreate.status, 201, 'a 32-character hexadecimal owner key is valid');
  const longKeyCreate = await create('https://example.org/long-key', 'long001', 'c'.repeat(300));
  assert.equal(longKeyCreate.status, 201, 'valid owner keys can exceed 256 hexadecimal characters');

  const adminHeaders = { 'X-Admin-Token': adminToken };
  const adminList = await fetch(`${baseUrl}/api/links`, { headers: adminHeaders });
  assert.equal(adminList.status, 200);
  const adminCodes = (await adminList.json()).map(link => link.code).sort();
  assert.deepEqual(adminCodes, ['legacy1', 'long001', 'min001', 'owner01', 'owner02'], 'admin sees owned and legacy links');
  assert.equal((await fetch(`${baseUrl}/api/links/legacy1/stats`, { headers: adminHeaders })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/links/owner02`, { method: 'DELETE', headers: adminHeaders })).status, 204, 'admin can delete another owner\'s link');
  assert.equal((await fetch(`${baseUrl}/api/links/legacy1`, { method: 'DELETE', headers: adminHeaders })).status, 204, 'admin can delete legacy links');

  assert.equal((await fetch(`${baseUrl}/api/links/owner01`, { method: 'DELETE', headers: { 'X-Owner-Key': ownerA } })).status, 204);
  assert.equal((await fetch(`${baseUrl}/owner01`, { redirect: 'manual' })).status, 404, 'deleted short link no longer redirects');

  const invalidKey = await create('https://example.org/invalid-key', 'invalid1', 'not-hex'.repeat(5));
  assert.equal(invalidKey.status, 401);

  for (let i = 0; i < 4; i += 1) {
    const response = await create('ftp://example.org/not-valid', undefined, ownerA);
    assert.equal(response.status, 400);
  }
  assert.equal((await create('ftp://example.org/too-many', undefined, ownerA)).status, 429, 'link creation is limited to 10 per 15 minutes');

  let apiLimitResponse;
  for (let i = 0; i < 61; i += 1) {
    apiLimitResponse = await fetch(`${baseUrl}/api/links`, { headers: { 'X-Owner-Key': ownerA } });
  }
  assert.equal(apiLimitResponse.status, 429, 'other API routes are limited to 60 per minute');
  const csp = apiLimitResponse.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self' https: 'unsafe-inline'/);
  assert.equal(apiLimitResponse.headers.get('x-powered-by'), null);
});
