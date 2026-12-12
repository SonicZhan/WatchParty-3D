// Local load test with real HTTP and ws connections. No live providers or existing room state.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const { WebSocket, WebSocketServer } = createRequire(new URL('../server/package.json', import.meta.url))('ws');
const host = '127.0.0.1';
const ticks = 24;
const interval = 70;
const parallel = 12;
const legacy = process.argv.includes('--legacy');
const staggered = process.argv.includes('--staggered');
const ms = n => Math.round(n * 100) / 100;

function asset(origin, etag) {
  const headers = { 'Accept-Encoding': 'br' };
  if (etag) headers['If-None-Match'] = etag;
  return new Promise((resolve, reject) => {
    get(origin + '/vendor/three.min.js', { headers, signal: AbortSignal.timeout(10000) }, res => {
      let bytes = 0;
      res.on('data', chunk => { bytes += chunk.length; });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, bytes, etag: res.headers.etag }));
    }).on('error', reject);
  });
}

async function run(count) {
  assert.ok(Number.isInteger(count) && count >= 2 && count <= 50, 'Use 2–50 peers');
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(path.join(tmpdir(), 'cinema-bench-'));
  const password = randomBytes(20).toString('hex');
  const roomId = '12345678';
  const peers = [];
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('ROOM_')) delete env[key];
  const child = fork(new URL(import.meta.url), ['--child'], {
    silent: true, windowsHide: true,
    env: { ...env, ROOM_PORT: String(port), ROOM_HOST: host, ROOM_ID: roomId,
      ROOM_CAPACITY: String(count), ROOM_DATA_DIR: dir, ROOM_PASSWORD: password },
  });
  const receive = () => once(child, 'message', { signal: AbortSignal.timeout(10000) }).then(([data]) => data);
  async function cpu() {
    const pending = receive();
    child.send('cpu');
    return await pending;
  }
  async function measure(work) {
    const start = await cpu();
    const at = performance.now();
    const result = await work();
    const elapsedMs = Math.round(performance.now() - at);
    const { cpuUs, ...stats } = await cpu();
    return { ...result, elapsedMs, serverCpuMs: Math.round((cpuUs - start.cpuUs) / 1000), ...stats };
  }
  try {
    await receive();
    const result = { node: process.version, peers: count, ticks, interval, parallel, legacy, staggered };
    let etag;
    for (const key of ['cold', 'repeat']) {
      result[key] = await measure(async () => {
        const replies = await Promise.all(Array.from({ length: parallel }, () => asset(origin, etag)));
        assert.ok(replies.every(r => r.status === (etag ? 304 : 200)));
        etag = replies[0].etag;
        return { status: replies[0].status, bytes: replies.reduce((n, r) => n + r.bytes, 0) };
      });
    }
    let messages = 0, packets = 0, bytes = 0;
    const sent = new Map(), latencies = [];
    const ids = [];
    const deliveries = [];
    for (let i = 0; i < count; i++) {
      const login = await fetch(origin + '/api/login', {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId, password, name: 'viewer-' + i }),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(login.status, 200);
      await login.json();
      const cookie = login.headers.get('set-cookie').split(';')[0];
      const ws = new WebSocket('ws://' + host + ':' + port + '/ws', { headers: { origin, cookie } });
      peers.push(ws);
      const [hello] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
      const welcome = JSON.parse(hello);
      assert.equal(welcome.type, 'welcome');
      ids.push(welcome.selfId);
      sent.set(welcome.selfId, new Map());
      if (!legacy) {
        assert.equal(welcome.stateBatch?.version, 1, 'Missing negotiation, use --legacy for older servers');
        ws.send(JSON.stringify({ type: 'state-batch', version: 1 }));
      }
      const yawIndex = 1 + (welcome.stateBatch?.fields.indexOf('yaw') ?? -1);
      const inbox = new Map();
      deliveries.push(inbox);
      function received(id, yaw, now) {
        if (!inbox.has(id)) inbox.set(id, []);
        inbox.get(id).push(yaw);
        const start = sent.get(id).get(yaw);
        assert.ok(Number.isFinite(start), 'Unexpected delivery');
        latencies.push(now - start);
        messages++;
      }
      ws.on('message', (raw, binary) => {
        if (binary) return;
        const now = performance.now();
        const event = JSON.parse(raw);
        if (event.type === 'state') received(event.id, event.state.yaw, now);
        else if (!legacy && event.type === 'states') {
          for (const row of event.rows) received(row[0], row[yawIndex], now);
        } else return;
        packets++;
        bytes += raw.length;
      });
    }
    // First ping waits for the server to process every sender, second drains every receiver.
    async function drain() {
      for (let i = 0; i < 2; i++) {
        await Promise.all(peers.map(ws => {
          const pong = once(ws, 'pong', { signal: AbortSignal.timeout(5000) });
          ws.ping();
          return pong;
        }));
      }
    }
    let previousMoving = 0;
    async function poses(moving, rounds) {
      messages = packets = bytes = latencies.length = 0;
      for (const inbox of deliveries) inbox.clear();
      for (const times of sent.values()) times.clear();
      const groups = staggered ? Math.min(count, 25) : 1;
      for (let tick = 0; tick < rounds; tick++) {
        const at = performance.now();
        for (let group = 0; group < groups; group++) {
          for (let i = group; i < count; i += groups) {
            const motion = i < moving ? tick + 1 : 0;
            const state = { x: i / 10, z: 5, yaw: motion / 100, seated: 1,
              headTurn: motion / 50, gazeX: .125, gazeY: -.25, speech: 0 };
            const raw = JSON.stringify({ type: 'state', state });
            sent.get(ids[i]).set(state.yaw, performance.now());
            peers[i].send(raw);
          }
          const delay = at + (group + 1) * interval / groups - performance.now();
          if (delay > 0) await wait(delay);
        }
      }
      if (staggered) await wait(20);
      await drain();
      // Check every sender/receiver pair. A silent viewer must still receive each
      // movement and the final stop, even when subsequent repeats are suppressed.
      const sequence = Array.from({ length: rounds }, (_, i) => (i + 1) / 100);
      for (const [index, inbox] of deliveries.entries()) {
        assert.ok(!inbox.has(ids[index]));
        for (const [sender, id] of ids.entries()) {
          if (sender === index) continue;
          const yaws = inbox.get(id) || [];
          if (sender < moving) assert.deepEqual(yaws, sequence);
          else {
            if (sender < previousMoving) assert.ok(yaws.length, 'Missing stop');
            assert.ok(yaws.every(yaw => yaw === 0));
          }
        }
      }
      previousMoving = moving;
      latencies.sort((a,b) => a-b);
      const percentile = q => ms(latencies[Math.ceil(q * latencies.length) - 1] || 0);
      return { moving, messages, packets, bytes, p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99) };
    }
    await drain();
    await poses(count, 5);
    result.active = await measure(() => poses(count, ticks));
    result.mixed = await measure(() => poses(Math.ceil(count / 4), ticks));
    result.idle = await measure(() => poses(0, ticks));
    assert.equal(result.active.messages, count * (count - 1) * ticks, 'Incomplete active workload');
    console.log(JSON.stringify(result));
  } finally {
    for (const ws of peers) ws.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      const timeout = setTimeout(() => child.kill('SIGKILL'), 3000);
      try {
        if (child.connected) child.disconnect();
        await exited;
      } finally { clearTimeout(timeout); }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[2] === '--child' && process.send) {
  process.on('disconnect', () => process.exit());
  // Observe only the isolated benchmark server, without adding metrics to production traffic.
  const sockets = new Set();
  const emit = WebSocketServer.prototype.emit;
  WebSocketServer.prototype.emit = function (event, ...args) {
    if (event === 'connection') {
      const [socket] = args;
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    }
    return emit.call(this, event, ...args);
  };
  const loop = monitorEventLoopDelay({ resolution: 5 });
  loop.enable();
  let buffered = 0;
  setInterval(() => {
    for (const ws of sockets) buffered = Math.max(buffered, ws.bufferedAmount);
  }, 5).unref();
  await import('../server/room.mjs');
  process.on('message', () => {
    const { user, system } = process.cpuUsage();
    process.send({ cpuUs: user + system, loopP95Ms: ms(loop.percentile(95) / 1e6),
      loopMaxMs: ms(loop.max / 1e6), sampledPeakBufferedBytes: buffered, rssMiB: ms(process.memoryUsage.rss() / 1048576) });
    loop.reset();
    buffered = 0;
  });
  process.send('ready');
} else {
  await run(Number(process.argv[2] || 12));
}
