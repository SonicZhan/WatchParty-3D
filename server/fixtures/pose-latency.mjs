import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';

// Optional timing probe for spectator-game-browser. Observe real mouse events, send(), and the
// far browser's corresponding WebGL render submission. This does not measure physical scan-out.
export function installPoseProbe(legacy) {
  if (window !== window.top) return;
  const time = () => performance.timeOrigin + performance.now();
  const probe = window.poseProbe = {
    inputs: [], frames: [], last: false,
    rendered(avatar) {
      if (!this.active || avatar?.item !== 'lightboard' || this.last === avatar.raised) return;
      this.last = avatar.raised;
      this.frames.push({ raised: avatar.raised, rendered: time() });
    },
  };
  for (const type of ['mousedown','mouseup']) {
    window.addEventListener(type, event => {
      if (probe.active && event.button === 0) probe.inputs.push({ raised: type === 'mousedown', input: time() });
    }, true);
  }
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function(data) {
    if (typeof data === 'string' && data.startsWith('{')) {
      const m = JSON.parse(data);
      if (legacy && m.type === 'state-batch') return;
      const change = probe.inputs.at(-1);
      if (m.type === 'state') {
        const now = time();
        if (change && !change.sent && m.state.raised === change.raised) {
          change.sent = now;
          change.interval = now - probe.previousSend;
        }
        probe.previousSend = now;
      }
    }
    return send.call(this, data);
  };
}

export async function measurePoses(t, { a, b, origin, id, password, mode, count }) {
  assert.ok(count >= 2 && count <= 50 && Number.isInteger(count));
  const peers = [];
  let timer;
  try {
    // Add load after both human-controlled rigs, so observedAvatars[1] remains the remote player.
    for (let i = 2; i < count; i++) {
      const res = await fetch(origin + '/api/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ roomId: id, password, name: 'load-' + i }) });
      assert.equal(res.status, 200);
      await res.arrayBuffer();
      const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws', {
        origin, headers: { cookie: res.headers.get('set-cookie').split(';')[0] },
      });
      peers.push(ws);
      await once(ws, 'message');
      if (mode === 'batch') ws.send(JSON.stringify({ type: 'state-batch', version: 1 }));
    }
    let tick = 0;
    timer = setInterval(() => {
      const raw = JSON.stringify({ type: 'state', state: { x: 4, z: 6, yaw: Math.sin(++tick / 15) } });
      for (const ws of peers) ws.send(raw);
    }, 70);
    await wait(1200);
    for (const page of [a, b]) await page.evaluate(() => { window.poseProbe.active = true; });
    for (let i = 0; i < 24; i++) {
      await wait(20 + (i * 17) % 65);
      if (i % 2 === 0) await a.mouse.down();
      else await a.mouse.up();
      await b.waitForFunction(n => poseProbe.frames.length > n, i, { timeout: 6000 });
    }
    const inputs = await a.evaluate(() => poseProbe.inputs);
    const frames = await b.evaluate(() => poseProbe.frames);
    assert.equal(inputs.length, 24);
    assert.deepEqual(inputs.map(s => s.raised), frames.map(s => s.raised));
    const ms = n => Math.round(n * 100) / 100;
    const summary = key => {
      const times = frames.map((s,i) => s.rendered - inputs[i][key]).sort((x,y) => x-y);
      assert.ok(times.every(n => Number.isFinite(n) && n >= 0));
      return { p50: ms(times[11]), p95: ms(times[22]), max: ms(times[23]) };
    };
    const early = inputs.filter(s => s.interval < 65).length;
    t.diagnostic(JSON.stringify({ mode, count, transitions: frames.length, early, inputToRenderMs: summary('input'),
      sendToRenderMs: summary('sent') }));
    if (mode === 'batch') assert.ok(early > 0, 'discrete actions can use an earlier transmission slot');
  } finally {
    clearInterval(timer);
    for (const ws of peers) ws.terminate();
    await Promise.all([a, b].map(page => page.evaluate(() => { poseProbe.active = false; })));
  }
}
