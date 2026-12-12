import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Agent, request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { exerciseIngress } from './fixtures/ingress-load.mjs';

const host = '127.0.0.1';
const seconds = Number(process.env.CINEMA_INGRESS_SOAK_SECONDS || 0);
assert.ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600);
const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python3.12' : 'python3');
const openssl = process.env.OPENSSL_BIN || (process.platform === 'win32'
  ? 'C:/Program Files/Git/mingw64/bin/openssl.exe' : 'openssl');

async function freePort() {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function peakMiB(child) {
  // OS high-water mark, including short TLS handshake peaks. This is test-only telemetry.
  if (process.platform === 'win32') {
    const bytes = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-Process -Id ' + child.pid + ').PeakWorkingSet64'], { windowsHide: true, encoding: 'utf8' });
    return Math.round(Number(bytes) / 1048576);
  }
  if (process.platform === 'linux') {
    const status = await readFile('/proc/' + child.pid + '/status', 'utf8');
    return Math.round(Number(status.match(/^VmHWM:\s+(\d+)/m)?.[1]) / 1024);
  }
}

test('TLS ingress serves 50 members, overlapping SSE reconnects and simultaneous page requests', { timeout: 60000 + seconds * 1000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'room-ingress-'));
  const children = [], streams = [], peers = [], welcomes = [];
  const agent = new Agent({ keepAlive: true });
  t.after(async () => {
    for (const res of streams) res.destroy();
    for (const ws of peers) ws.terminate();
    agent.destroy();
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        const done = once(child, 'exit');
        child.kill();
        await done;
      }
    }
    await rm(dir, { force: true, recursive: true, maxRetries: 4 });
  });
  const cert = path.join(dir,'local.crt'), key = path.join(dir,'local.key');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-out', cert, '-keyout', key],
    { windowsHide: true, stdio: 'ignore' });
  const ca = await readFile(cert);
  const backend = await freePort();
  let port;
  do { port = await freePort(); } while (port === backend);
  const origin = 'https://' + host + ':' + port;
  const roomId = '12345678', password = randomBytes(16).toString('hex');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(ROOM_|INGRESS_)/.test(key)) delete env[key];
  async function start(command, args, ready, options = {}) {
    const child = spawn(command, args, { cwd: import.meta.dirname, env, windowsHide: true, ...options });
    children.push(child);
    const lines = createInterface({ input: child.stdout });
    try {
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => reject(Error('Fixture exited with ' + code)));
        lines.on('line', line => { if (line.includes(ready)) resolve(); });
      });
    } finally {
      lines.close();
    }
  }
  // Use the actual backend. No external requests or live platform credentials in this fixture.
  const offline = 'globalThis.fetch=async()=>{throw Error("offline fixture")}';
  await start(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(offline), 'room.mjs'],
    'listening on', { env: { ...env, ROOM_HOST: host, ROOM_PORT: String(backend), ROOM_DATA_DIR: dir,
      ROOM_PUBLIC_URL: origin, ROOM_CAPACITY: '50', ROOM_ID: roomId, ROOM_PASSWORD: password } });
  const boot = 'import asyncio,sys,ingress; ingress.CERT,ingress.KEY=sys.argv[1:3]; ' +
    'asyncio.run(ingress.run(host="127.0.0.1",port=int(sys.argv[3]),backend_port=int(sys.argv[4])))';
  // Resolve Windows Python launchers so that teardown and peak memory target the interpreter itself.
  const interpreter = execFileSync(python, ['-B', '-c', 'import sys; print(sys.executable)'],
    { windowsHide: true, encoding: 'utf8' }).trim();
  await start(interpreter, ['-B','-c',boot,cert,key,String(port),String(backend)], 'Ingress listening');
  function http(route, cookie, body, stream = false) {
    return new Promise((resolve,reject) => {
      const headers = { origin, cookie: cookie || '', 'content-type': 'application/json' };
      const req = request(origin + route, { method: body ? 'POST' : 'GET', ca, headers, agent: stream ? false : agent }, res => {
        res.on('error', reject);
        if (res.statusCode !== 200) {
          res.resume();
          return reject(Error(route + ' returned ' + res.statusCode));
        }
        if (stream) {
          streams.push(res);
          res.once('data', () => { req.setTimeout(0); resolve(res); });
        } else {
          res.resume();
          res.once('end', () => resolve(res));
        }
      });
      req.setTimeout(12000, () => req.destroy(Error('loopback timeout')));
      req.on('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  const cookies = [];
  for (let i = 0; i < 50; i++) {
    const res = await http('/api/login', null, { name: 'fixture-' + i, roomId, password });
    cookies.push(res.headers['set-cookie'][0].split(';')[0]);
  }
  for (const cookie of cookies) {
    const ws = new WebSocket(origin.replace('https:', 'wss:') + '/ws', { ca, origin, headers: { cookie } });
    peers.push(ws);
    const [welcome] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
    welcomes.push(JSON.parse(welcome));
    assert.equal(welcomes.at(-1).type, 'welcome');
  }
  const connect = cookie => http('/api/bili-advent-danmu', cookie, null, true);
  const first = await Promise.all(cookies.map(connect));
  const reconnects = await Promise.allSettled(cookies.map(connect));
  const pages = await Promise.allSettled(cookies.map(cookie => http('/api/room', cookie)));
  const count = jobs => jobs.filter(job => job.status === 'fulfilled').length;
  const [backendPeakMiB, ingressPeakMiB] = await Promise.all(children.map(peakMiB));
  t.diagnostic(JSON.stringify({ peers: peers.length, original: first.length, reconnected: count(reconnects),
    pages: count(pages), backendPeakMiB, ingressPeakMiB }));
  assert.equal(count(reconnects), 50);
  assert.equal(count(pages), 50);
  assert.ok(streams.every(res => !res.destroyed));
  first.forEach(res => res.destroy());
  if (seconds) {
    const result = await exerciseIngress(peers, welcomes, seconds);
    assert.ok(streams.slice(50).every(res => !res.destroyed));
    const [backendPeakMiB, ingressPeakMiB] = await Promise.all(children.map(peakMiB));
    t.diagnostic(JSON.stringify({ ...result, backendPeakMiB, ingressPeakMiB }));
  }
  await Promise.all(peers.map(ws => {
    const pong = once(ws, 'pong', { signal: AbortSignal.timeout(5000) });
    ws.ping();
    return pong;
  }));
});
