import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

// Stage only files shipped in the worker image. Replace platform discovery and FFmpeg's
// network input, retaining its real segmenter, raw frame decoder, FFprobe and HTTP routes.
const offline = `
  import cp from 'node:child_process';
  import fs from 'node:fs';
  import fsp from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const room = { room_id: 6979222, nickname: '玩机器丶Machine', show_status: 1, videoLoop: 0 };
  globalThis.fetch = async () => Response.json({ room });
  const spawn = cp.spawn, sync = fs.readFileSync, read = fsp.readFile;
  const stats = { sync: 0, async: 0, starts: 0 };
  const csv = name => String(name).endsWith('segments.csv');
  fs.readFileSync = function(name, ...args) {
    if (csv(name)) stats.sync++;
    return sync(name, ...args);
  };
  fsp.readFile = async function(name, ...args) {
    if (csv(name)) stats.async++;
    return read(name, ...args);
  };
  cp.spawn = function(file, args, options) {
    if (args.includes('-tls_verify')) {
      stats.starts++;
      args = [...args.slice(0, args.indexOf('-tls_verify')),
        '-re', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=12',
        '-f', 'lavfi', '-i', 'sine=frequency=713:sample_rate=48000',
        ...args.slice(args.indexOf('-i') + 2)];
      args[args.indexOf('0:a:0')] = '1:a:0';
    }
    return spawn(file, args, options);
  };
  syncBuiltinESMExports();
  process.on('message', msg => {
    if (msg === 'stop') { process.emit('SIGTERM'); process.disconnect(); }
    else process.send(stats);
  });
`;

test('standalone image command serves synthetic live HLS and shares index reads across viewers', { timeout: 35000 }, async t => {
  const dockerfile = await readFile(new URL('./Commentary.Dockerfile', import.meta.url), 'utf8');
  const copy = dockerfile.match(/^COPY (.+) \.\/\s*$/m);
  const cmd = dockerfile.match(/^CMD (\[.+\])\s*$/m);
  assert.ok(copy && cmd, 'worker needs runtime files and an executable default command');
  const [node, entry] = JSON.parse(cmd[1]);
  assert.deepEqual([node, entry], ['node', 'commentary-worker.mjs']);
  for (const exe of [process.env.FFMPEG_PATH || 'ffmpeg', process.env.FFPROBE_PATH || 'ffprobe']) {
    if (spawnSync(exe, ['-version']).error?.code === 'ENOENT') return t.skip('FFmpeg and FFprobe required');
  }
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://' + host + ':' + port + '/api/commentary/';
  const dir = await mkdtemp(join(tmpdir(), 'cinema-worker-'));
  for (const name of copy[1].split(/\s+/)) {
    assert.match(name, /^[a-z-]+\.mjs$/);
    await copyFile(new URL('./' + name, import.meta.url), join(dir, name));
  }
  const child = fork(join(dir, entry), [], {
    silent: true, cwd: dir, env: { ...process.env, COMMENTARY_PORT: String(port), DOUYU_COMMENTARY_ENABLED: '1',
      DOUYU_COMMENTARY_MEDIA_URL: 'https://fixture.invalid/live', TMPDIR: dir, TEMP: dir, TMP: dir },
    execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(offline)],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const done = once(child, 'exit');
    if (child.connected) child.send('stop');
    const kill = setTimeout(() => child.kill('SIGKILL'), 4000);
    try { await done; } finally { clearTimeout(kill); }
  });
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const stats = async () => {
    const reply = once(child, 'message');
    child.send('stats');
    return (await reply)[0];
  };
  const status = async () => (await fetch(base + 'status')).json();
  let snapshot;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, 'worker exited during startup');
    try { snapshot = await status(); } catch {}
    if (snapshot?.state === 'live') break;
    await wait(150);
  }
  assert.equal(snapshot?.state, 'live');
  assert.ok(snapshot.segmentSeconds.length >= 3);
  const before = await stats();
  const batch = await Promise.all(Array.from({ length: 50 }, status));
  assert.ok(batch.every(s => s.state === 'live' && s.generation === snapshot.generation));
  const manifest = await (await fetch(base + 'live.m3u8')).text();
  assert.match(manifest, /^#EXTM3U/);
  const name = manifest.split('\n').find(line => line.endsWith('.ts'));
  assert.ok(name?.startsWith('segment-' + snapshot.generation));
  const segment = await fetch(base + name);
  assert.equal(segment.headers.get('content-type'), 'video/mp2t');
  assert.ok((await segment.arrayBuffer()).byteLength > 4096);
  const after = await stats();
  t.diagnostic(JSON.stringify({ before, after }));
  assert.equal(after.starts, 1);
  assert.equal(after.sync, 0);
  assert.ok(after.async > 0 && after.async - before.async <= 2);
  const frames = Array.from({length:13}, (_,i) => ({ time:i/2,
    gray:Buffer.from(Array.from({length:144}, (_,j) => (i*37+j*13)%256)).toString('base64') }));
  const match = (epoch, generation) => fetch(base + 'match', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ epoch, generation, frames }) });
  const viewers = await Promise.all(Array.from({ length: 50 }, (_,i) => match(i, snapshot.generation)));
  assert.equal(viewers.filter(r=>r.status===200).length, 50, 'full-room initial matching burst');
  const results = await Promise.all(viewers.map(r => r.json()));
  assert.ok(results.every((result,i) => result.epoch === i && result.generation === snapshot.generation && !result.ok));
  assert.ok((await Promise.all(Array.from({ length: 12 }, (_,i) => match(i, snapshot.generation))))
    .some(r => r.status === 429), 'the burst must remain bounded');
  await wait(400);
  assert.equal((await (await match(99, 'obsolete')).json()).reason, 'generation-unavailable');
});
