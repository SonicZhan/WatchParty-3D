import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import vm from 'node:vm';

const script = await readFile(new URL('../screen-share.js', import.meta.url), 'utf8');
function fixture(t, { start, upload, audio = true, clock = performance } = {}) {
  const window = {}, ended = [], uploads = [], stops = [], stats = [], starts = [];
  let recorder;
  const video = { addEventListener() {}, stop() {} };
  const stream = { getTracks: () => [video], getVideoTracks: () => [video], getAudioTracks: () => audio ? [{}] : [] };
  class MediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_, options) { recorder = this; this.options = options; }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
    push(...parts) { this.ondataavailable?.({ data: new Blob(parts) }); }
  }
  const ok = info => Response.json(info);
  async function fetch(url, options) {
    if (url.endsWith('/start')) {
      starts.push({ body: JSON.parse(options.body), key: options.headers['x-watch-key'] });
      return start || ok({ id: starts.length === 1 ? 'local' : 'reduced', uploadKey: 'test',
        canReplace: true, uploadBytesPerSecond: 480 * 1024, maxUploadBytes: 128 * 1024 });
    }
    if (url.endsWith('/stop')) { stops.push(JSON.parse(options.body)); return ok({ ok: true }); }
    assert.match(url, /\/upload\?/);
    const seq = Number(new URL(url, 'http://localhost').searchParams.get('seq'));
    uploads.push({ seq, ...options });
    return upload?.(uploads.length, options) || ok({ nextSeq: seq + 1 });
  }
  vm.runInNewContext(script, { window, MediaRecorder, fetch, setTimeout, clearTimeout, setInterval, clearInterval,
    performance: clock, AbortController, Blob, URL });
  const pub = window.createScreenSharePublisher({ stream, transport: 'relay', maxBitrateMbps: 10, peerId: 'viewer', sessionId: 'active',
    onEnded: reason => ended.push(reason), onStats: info => stats.push(info) });
  t.after(() => pub.stop());
  return { pub, ended, uploads, stops, stats, starts, get recorder() { return recorder; } };
}

test('HTTP recording respects sustained bandwidth, part limits and exact byte order', async t => {
  const r = fixture(t);
  await tick();
  assert.ok(r.recorder.options.bitsPerSecond > 2_500_000);
  assert.ok(r.recorder.options.bitsPerSecond <= Math.floor(480 * 1024 * 8 * 0.85));
  r.recorder.push(new Uint8Array(300000).fill(1));
  r.recorder.push(new Uint8Array(3000).fill(2));
  await tick();
  assert.deepEqual(r.uploads.map(e => e.seq), [0, 1, 2, 3]);
  assert.ok(r.uploads.every(e => e.body.size <= 128 * 1024));
  assert.deepEqual(Buffer.from(await new Blob(r.uploads.map(e => e.body)).arrayBuffer()),
    Buffer.concat([Buffer.alloc(300000, 1), Buffer.alloc(3000, 2)]));
  assert.deepEqual(r.ended, []);
});

test('relay retries the exact part after throttling, a network error and an in-flight conflict', { timeout: 4000 }, async t => {
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const r = fixture(t, { upload(n) {
    if (n === 1) return Response.json({ error: 'upload_rate', retryAfterMs: 5 }, { status: 429 });
    if (n === 2) throw Error('transient network error');
    if (n === 3) return Response.json({ error: 'upload_in_progress' }, { status: 409 });
    if (n === 5) finish();
  } });
  await tick();
  r.recorder.push('first');
  r.recorder.push('second');
  await tick();
  assert.deepEqual(r.ended, []);
  await done;
  assert.deepEqual(r.uploads.map(u => u.seq), [0, 0, 0, 0, 1]);
  assert.deepEqual(await Promise.all(r.uploads.map(u => u.body.text())), ['first', 'first', 'first', 'first', 'second']);
  assert.deepEqual(r.ended, []);
});

test('a stalled upload cannot retain an unbounded recording or leave a watch session behind', async t => {
  const r = fixture(t, { upload: (_, { signal }) => new Promise((_, reject) =>
    signal?.addEventListener('abort', () => reject(Error('cancelled')), { once: true })) });
  await tick();
  for (let i = 0; i < 40; ++i) r.recorder.push(new Uint8Array(128 * 1024));
  await tick();
  assert.deepEqual(r.ended, ['relay_backlog']);
  assert.equal(r.recorder.state, 'inactive');
  assert.equal(r.uploads.length, 1);
  assert.ok(r.uploads[0].signal.aborted);
  r.pub.stop();
  assert.deepEqual(r.stops, [{ id: 'local' }]);
});

test('reject permanent conflicts, stop only once and release sessions that start after cancellation', async t => {
  const r = fixture(t, { upload: () => Response.json({ error: 'retry_mismatch' }, { status: 409 }) });
  await tick();
  r.recorder.push('bad');
  await tick();
  assert.equal(r.uploads.length, 1);
  assert.deepEqual(r.ended, ['relay_upload_error']);
  assert.equal(r.recorder.state, 'inactive');
  r.pub.stop();
  assert.equal(r.stops.length, 1);
  let resolve;
  const late = fixture(t, { start: new Promise(ok => { resolve = ok; }) });
  late.pub.stop();
  resolve(Response.json({ id: 'late', uploadKey: 'test' }));
  await tick();
  assert.equal(late.recorder, undefined);
  assert.deepEqual(late.stops, [{ id: 'late' }]);
  assert.deepEqual(late.ended, []);
});

test('sustained congestion switches to a lower bitrate in a fresh WebM epoch', async t => {
  let time = 0;
  const r = fixture(t, { clock: { now: () => time }, upload() { time += 1700; } });
  await tick();
  const original = r.recorder;
  original.push('init');
  original.push('old data');
  original.push('old backlog');
  await tick();
  assert.equal(r.starts.length, 2);
  assert.equal(r.starts[1].body.replaceId, 'local');
  assert.equal(r.starts[1].key, 'test');
  assert.equal(original.state, 'inactive');
  assert.ok(r.recorder.options.bitsPerSecond < original.options.bitsPerSecond);
  assert.equal(r.recorder.state, 'recording');
  original.push('late');
  r.recorder.push('new init');
  await tick();
  assert.deepEqual(r.uploads.map(p => p.seq), [0, 1, 0]);
  assert.deepEqual(await Promise.all(r.uploads.map(p => p.body.text())), ['init', 'old data', 'new init']);
  assert.deepEqual(r.ended, []);
  r.pub.stop();
  assert.deepEqual(r.stops, [{ id: 'reduced' }]);
});
