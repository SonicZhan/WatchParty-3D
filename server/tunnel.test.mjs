import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_ICE_SERVERS,
  cloudflaredMirrors,
  ensureCloudflared,
  extractTunnelUrl,
  formatProgressBar,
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
