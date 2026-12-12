import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

export const browserGraphics = process.platform === 'win32'
  ? ['--enable-gpu', '--use-angle=d3d11']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export function isolatedRoomEnv(overrides) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(ROOM_|COMMENTARY_|DOUYU_)/i.test(key)) delete env[key];
  return { ...env, ...overrides, ROOM_HOST: '127.0.0.1', ROOM_PUBLIC_URL: '', ROOM_ICE_SERVERS: '[]' };
}

// The out-of-room media services must stay offline even if the workstation runs a local worker.
export function outsideViewerFixture(url, origin) {
  return url.protocol.startsWith('http') && (url.origin !== origin ||
    /^\/api\/(?:commentary\/|huya(?:-|$)|bili-|programme$)/.test(url.pathname));
}

export async function localRoom(t, { capacity = 12, preload = '' } = {}) {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const data = await mkdtemp(path.join(tmpdir(), 'cinema-local-'));
  const password = randomBytes(16).toString('hex'), roomId = '12345678';
  const token = randomBytes(24).toString('base64url');
  const env = isolatedRoomEnv({ ROOM_PORT: String(port), ROOM_DATA_DIR: data,
    ROOM_CAPACITY: String(capacity), ROOM_ID: roomId, ROOM_PASSWORD: password, ROOM_HOST_TOKEN: token });
  const child = fork(new URL('../room.mjs', import.meta.url), [], { silent: true, env,
    execArgv: preload ? ['--import', 'data:text/javascript,' + encodeURIComponent(preload)] : [] });
  const sockets = new Set();
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    if (child.connected) child.disconnect();
    if (child.exitCode === null && !child.signalCode && child.pid) {
      const done = once(child, 'exit');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.kill();
      try { await done; } finally { clearTimeout(timer); }
    }
    await rm(data, { recursive: true, force: true, maxRetries: 4 });
  });
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => {
    throw Error('Local room failed to start');
  })]);
  const hostRequest = (endpoint, value) => fetch(origin + '/api/host/' + endpoint, {
    method: value ? 'POST' : 'GET', headers: { origin, authorization: 'Bearer ' + token,
      'content-type': 'application/json' }, body: JSON.stringify(value) });
  async function login(name = 'viewer') {
    const res = await fetch(origin + '/api/login', { method: 'POST',
      headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ roomId, password, name }) });
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function join(cookie) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin, headers: { cookie } });
    sockets.add(ws);
    ws.once('close', () => sockets.delete(ws));
    const events = [];
    ws.on('message', (data, binary) => events.push(binary ? data : JSON.parse(data)));
    return new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.once('unexpected-response', (_, res) => {
        res.resume();
        resolve({ status: res.statusCode, reason: res.statusMessage });
        ws.terminate();
      });
      ws.once('message', () => resolve({ status: 101, ws, events, welcome: events[0],
        send: message => ws.send(JSON.stringify(message)) }));
    });
  }
  return { origin, data, child, hostRequest, login, join };
}
