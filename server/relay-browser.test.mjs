import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { localRoom } from './fixtures/local-room.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd(), process.env.CODEX_MCP_NODE_PATH].filter(Boolean) }));

test('screen relay delivers decodable video to a late viewer, with and without system audio', { timeout: 65000 }, async t => {
  const { origin, hostRequest, login, join } = await localRoom(t);
  const password = 'synthetic-stream-only';
  const cfg = await hostRequest('screen-share/config', {
    allowClientShare: true, password, transport: 'relay', maxBitrateMbps: 10, maxBandwidthMbps: 30,
  });
  assert.equal(cfg.status, 200);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined),
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  t.after(() => browser.close());
  const errors = [];
  async function participant(name) {
    const cookie = await login(name);
    const { welcome } = await join(cookie);
    const context = await browser.newContext();
    const [key, value] = cookie.split('=');
    await context.addCookies([{ name: key, value, url: origin }]);
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/relay-test', route => route.fulfill({ contentType: 'text/html',
      body: '<video muted playsinline></video><script src="/screen-share.js"></script>' }));
    await page.goto(origin + '/relay-test');
    return { page, id: welcome.selfId };
  }
  const { page: publisher, id } = await participant('publisher');
  const { page: viewer } = await participant('viewer');
  const post = (key, data) => publisher.evaluate(async ({ key, data }) => {
    const res = await fetch('/api/screen-share/' + key, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data) });
    if (!res.ok) throw Error(key + ' ' + res.status);
    return res.json();
  }, { key, data });
  await post('unlock', { password });
  for (const audio of [false, true]) {
    const { state } = await post('start', { peerId: id, maxBitrateMbps: 10, maxBandwidthMbps: 30 });
    assert.equal(state.transport, 'relay');
    const started = publisher.waitForResponse(r => r.url().endsWith('/api/watch/start'));
    await publisher.evaluate(async ({ state, audio }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 480; canvas.height = 270;
      const ctx = canvas.getContext('2d');
      let frame = 0;
      const noise = ctx.createImageData(canvas.width, canvas.height);
      const pixels = new Uint32Array(noise.data.buffer);
      let seed = 123;
      const fetchReal = window.originalFetch ??= window.fetch;
      window.bytes = 0;
      window.fetch = async (url, options) => {
        const res = await fetchReal(url, options);
        if (String(url).includes('/api/watch/upload') && res.ok) {
          window.bytes += options.body.size;
          if (window.slow > 0) {
            window.slow--;
            await new Promise(resolve => setTimeout(resolve, 1700));
          }
        }
        return res;
      };
      window.paint = setInterval(() => {
        if (audio) {
          for (let i = 0; i < pixels.length; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            pixels[i] = 0xff000000 | (seed >>> 8);
          }
          ctx.putImageData(noise, 0, 0);
          return;
        }
        ctx.fillStyle = frame % 2 === 0 ? '#19e17a' : '#58bde3';
        ctx.fillRect(0, 0, 480, 270);
        ctx.fillStyle = '#111';
        ctx.fillRect((frame++ * 12) % 410, 100, 64, 64);
      }, 50);
      const stream = canvas.captureStream(20);
      if (audio) {
        const ac = window.ac = new AudioContext(), out = ac.createMediaStreamDestination();
        const tone = ac.createOscillator();
        tone.connect(out);
        tone.start();
        await ac.resume();
        stream.addTrack(out.stream.getAudioTracks()[0]);
      }
      window.ended = [];
      window.pub = createScreenSharePublisher({ ...state, peerId: state.sharerId, stream,
        onEnded: reason => ended.push(reason), onStats: stats => window.stats = stats });
    }, { state, audio });
    const info = await (await started).json();
    assert.equal(info.uploadBytesPerSecond, 640 * 1024);
    assert.equal(info.maxUploadBytes, 768 * 1024);
    await publisher.waitForFunction(() => window.stats || window.ended.length);
    assert.equal(await publisher.evaluate(() => stats.perViewerBitrateBps), 4194304);
    const deadline = Date.now() + 12000;
    while (true) {
      const s = await viewer.evaluate(async () => (await fetch('/api/watch/status')).json());
      if (s.ready && s.liveMs >= 2200 && s.lastSeq >= 5) break;
      assert.ok(Date.now() < deadline, 'no playable stream after 12 seconds');
      await wait(200);
    }
    const first = viewer.waitForRequest(r => r.url().includes('/api/watch/chunk?'));
    await viewer.evaluate(state => {
      window.video = document.querySelector('video');
      window.rx = createScreenShareReceiver({ ...state, video });
    }, state);
    const seq = Number(new URL((await first).url()).searchParams.get('seq'));
    const status = await viewer.evaluate(async () => (await fetch('/api/watch/status')).json());
    t.diagnostic(JSON.stringify({ audio, seq, latest: status.lastSeq, anchors: status.anchors.map(a => a.seq) }));
    assert.ok(status.anchors.some(a => a.seq === seq), 'late viewer must start from a keyframe, got seq ' + seq);
    assert.equal(status.mime, audio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8');
    await viewer.waitForFunction(() => video.videoWidth === 480 && video.getVideoPlaybackQuality().totalVideoFrames >= 8 &&
      video.currentTime > 0.25 && !video.paused, null, { timeout: 12000 });
    const before = await viewer.evaluate(() => video.currentTime);
    await viewer.waitForFunction(t => video.currentTime > t + 0.7, before, { timeout: 5000 });
    assert.equal(await viewer.evaluate(() => video.webkitAudioDecodedByteCount > 0), audio);
    if (audio) {
      const old = await viewer.evaluate(() => video.src);
      const reduced = publisher.waitForResponse(r => r.url().endsWith('/api/watch/start'), { timeout: 12000 });
      await publisher.evaluate(() => { window.slow = 2; });
      const next = await (await reduced).json();
      assert.notEqual(next.id, info.id);
      await publisher.waitForFunction(() => stats.limitation === 'bandwidth', null, { timeout: 3000 });
      const rate = await publisher.evaluate(() => stats.perViewerBitrateBps);
      assert.ok(rate < 4194304);
      await viewer.waitForFunction(url => video.src !== url && video.readyState >= 3 && video.currentTime > .5 &&
        video.webkitAudioDecodedByteCount > 0 && !video.paused, old, { timeout: 10000 });
      // Stall one response until the receiver cancels it. No disconnect or manual retry.
      const stalledUrl = await viewer.evaluate(() => {
        const real = window.fetch;
        window.fetch = (url, opts) => {
          if (!window.stalled && String(url).includes('/api/watch/chunk')) {
            window.stalled = true;
            return new Promise((_, reject) => opts.signal.addEventListener('abort', () => {
              window.timedOut = true;
              reject(opts.signal.reason);
            }, { once: true }));
          }
          return real(url, opts);
        };
        return video.src;
      });
      await viewer.waitForFunction(() => window.timedOut, null, { timeout: 9500 });
      await viewer.waitForFunction(old => video.src !== old && !video.paused && video.readyState >= 3, stalledUrl, { timeout: 9000 });
      const time = await viewer.evaluate(() => video.currentTime);
      await viewer.waitForFunction(t => video.currentTime > t + .7, time, { timeout: 6000 });
      t.diagnostic(JSON.stringify({ reducedBps: rate, acceptedBytes: await publisher.evaluate(() => window.bytes) }));
    }
    assert.deepEqual(await publisher.evaluate(() => ended), []);
    await viewer.evaluate(() => rx.stop());
    await publisher.evaluate(() => { pub.stop(); clearInterval(paint); window.ac?.close(); });
    await post('stop', { peerId: id, sessionId: state.sessionId });
    assert.equal(await viewer.evaluate(async () => (await (await fetch('/api/watch/status')).json()).active), false);
    assert.deepEqual(errors, []);
  }
});
