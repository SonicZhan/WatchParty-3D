import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_ICE_SERVERS,
  cloudflaredMirrors,
  ensureCloudflared,
  extractTunnelUrl,
  formatProgressBar,
  formatTunnel429Help,
  isTunnelRateLimited,
  startNamedTunnel,
  startQuickTunnel,
  validBinaryHeader,
} from './tunnel.mjs';

test('extractTunnelUrl, cloudflaredMirrors, and domestic STUN defaults behave as expected', () => {
  assert.equal(
    extractTunnelUrl('2026-12-08 INF |  https://Fast-Alpha-123.trycloudflare.com  |'),
    'https://fast-alpha-123.trycloudflare.com',
  );
  assert.equal(extractTunnelUrl('no url yet'), null);

  const winMirrors = cloudflaredMirrors('win32', 'x64');
  assert.ok(winMirrors.length >= 4);
  assert.ok(!winMirrors[0].url.startsWith('https://github.com/'), 'China mirror should precede official GitHub');
  assert.match(winMirrors.at(-1).url, /^https:\/\/github\.com\/.*cloudflared-windows-amd64\.exe$/);

  const ice = JSON.parse(DEFAULT_ICE_SERVERS);
  assert.ok(ice[0].urls.some(u => u.includes('stun.miwifi.com')));
  assert.ok(ice[0].urls.some(u => u.includes('stun.qq.com')));

  assert.equal(validBinaryHeader(Buffer.from([0x4d, 0x5a, 0x90, 0x00]), 'win32'), true);
  assert.equal(validBinaryHeader(Buffer.from('<!do'), 'win32'), false);
  assert.equal(validBinaryHeader(Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 'linux'), true);
  assert.match(formatProgressBar({ received: 5 * 1024 * 1024, total: 10 * 1024 * 1024, speedBps: 2 * 1024 * 1024 }), /50\.0%/);
});

test('ensureCloudflared fails over across bad mirrors, validates magic header, emits progress, and caches binary', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-tunnel-test-'));
  let hits = { fail: 0, html: 0, good: 0 };
  const payload = Buffer.alloc(64 * 1024, 0x41);
  if (process.platform === 'win32') {
    payload[0] = 0x4d;
    payload[1] = 0x5a;
  } else {
    payload[0] = 0x7f;
    payload[1] = 0x45;
    payload[2] = 0x4c;
    payload[3] = 0x46;
  }

  const server = http.createServer((req, res) => {
    if (req.url === '/fail') {
      hits.fail++;
      res.writeHead(502);
      res.end('bad gateway');
    } else if (req.url === '/html') {
      hits.html++;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body>blocked</body></html>');
    } else if (req.url === '/good') {
      hits.good++;
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
      res.end(payload);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const progressEvents = [];
  const binPath = await ensureCloudflared({
    runtimeDir: dir,
    minBytes: 32 * 1024,
    mirrors: [
      { name: 'broken-502', url: `${base}/fail` },
      { name: 'fake-html', url: `${base}/html` },
      { name: 'valid-mirror', url: `${base}/good` },
    ],
    onProgress: ev => progressEvents.push(ev),
    log: () => {},
  });

  assert.equal(hits.fail, 1);
  assert.equal(hits.html, 1);
  assert.equal(hits.good, 1);
  assert.ok(progressEvents.some(e => e.done === true && e.received === payload.length));
  assert.deepEqual(await readFile(binPath), payload);

  // Second call uses cached binary without touching mirrors again
  const cachedPath = await ensureCloudflared({
    runtimeDir: dir,
    minBytes: 32 * 1024,
    mirrors: [{ name: 'should-not-call', url: `${base}/fail` }],
    log: () => {},
  });
  assert.equal(cachedPath, binPath);
  assert.equal(hits.fail, 1);
});

test('isTunnelRateLimited, formatTunnel429Help, startNamedTunnel validation, and quick tunnel retries', async t => {
  assert.equal(isTunnelRateLimited('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed'), true);
  assert.equal(isTunnelRateLimited('connected normally'), false);
  assert.match(formatTunnel429Help(), /429/);
  assert.match(formatTunnel429Help(), /Token/);

  await assert.rejects(() => startNamedTunnel({ binaryPath: process.execPath, token: 'bad token' }), /Token 无效/);

  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-tunnel-retry-'));
  const counterFile = path.join(dir, 'count.txt');
  const scriptFile = path.join(dir, 'fake-cf.mjs');
  await writeFile(counterFile, '0');
  await writeFile(scriptFile, `
    import { readFileSync, writeFileSync } from 'node:fs';
    const n = Number(readFileSync(${JSON.stringify(counterFile)}, 'utf8')) + 1;
    writeFileSync(${JSON.stringify(counterFile)}, String(n));
    if (process.env.FORCE_429 === '1' || n === 1) {
      console.error('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed');
      process.exit(1);
    }
    console.error('INF |  https://Retry-Success-123.trycloudflare.com  |');
    setInterval(() => {}, 1000);
  `);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // Attempt 1 simulates 429 exit; attempt 2 returns a trycloudflare URL
  const tunnel = await startQuickTunnel({
    binaryPath: 'mock-cf',
    localUrl: 'http://127.0.0.1:41732',
    maxAttempts: 2,
    retryDelayMs: 50,
    log: () => {},
    spawnProc: (_bin, _args, opts) => spawn(process.execPath, [scriptFile], opts),
  });
  assert.equal(tunnel.url, 'https://retry-success-123.trycloudflare.com');
  tunnel.stop();

  // Persistent 429 throws CLOUDFLARE_429 with actionable help
  await assert.rejects(
    () => startQuickTunnel({
      binaryPath: 'mock-cf',
      localUrl: 'http://127.0.0.1:41732',
      maxAttempts: 2,
      retryDelayMs: 30,
      log: () => {},
      spawnProc: (_bin, _args, opts) => spawn(process.execPath, [scriptFile], {
        ...opts,
        env: { ...process.env, FORCE_429: '1' },
      }),
    }),
    err => err.code === 'CLOUDFLARE_429' && /429/.test(err.message) && /Token/.test(err.message),
  );
});
