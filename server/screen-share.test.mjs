import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { WebSocket } from 'ws';
import { SCREEN_SHARE_LIMITS, clampScreenShareConfig, detectCloudflareRequest } from './screen-share.mjs';

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function nextMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for matching WS message'));
    }, timeoutMs);
    function onMsg(raw) {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }
    ws.on('message', onMsg);
  });
}

test('screen-share config clamping and Cloudflare detection respect bounds', () => {
  assert.equal(SCREEN_SHARE_LIMITS.defaultBandwidthMbps, 15);
  assert.equal(SCREEN_SHARE_LIMITS.minBandwidthMbps, 7.5);
  assert.equal(SCREEN_SHARE_LIMITS.maxBandwidthMbps, 100);
  assert.equal(SCREEN_SHARE_LIMITS.defaultBitrateMbps, 2.5);
  assert.equal(SCREEN_SHARE_LIMITS.minBitrateMbps, 1.5);
  assert.equal(SCREEN_SHARE_LIMITS.maxBitrateMbps, 10);

  assert.deepEqual(clampScreenShareConfig({}), {
    allowClientShare: false,
    maxBandwidthMbps: 15,
    maxBitrateMbps: 2.5,
    transport: 'p2p',
  });
  // Out-of-range values fall back safely to defaults
  assert.deepEqual(
    clampScreenShareConfig({ allowClientShare: true, maxBandwidthMbps: 120, maxBitrateMbps: 1.0, transport: 'invalid' }),
    { allowClientShare: true, maxBandwidthMbps: 15, maxBitrateMbps: 2.5, transport: 'p2p' }
  );
  assert.deepEqual(
    clampScreenShareConfig({ maxBandwidthMbps: 7.5, maxBitrateMbps: 10, transport: 'relay' }),
    { allowClientShare: false, maxBandwidthMbps: 7.5, maxBitrateMbps: 10, transport: 'relay' }
  );

  assert.equal(detectCloudflareRequest({ headers: { 'cf-ray': '1234-HKG' } }, ''), true);
  assert.equal(detectCloudflareRequest({ headers: { host: 'demo.trycloudflare.com' } }, ''), true);
  assert.equal(detectCloudflareRequest({ headers: { host: '127.0.0.1:41732' } }, ''), false);
});

test('host and password-gated client screen sharing P2P signaling, permissions, and persistence', { timeout: 18000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-screenshare-test-'));
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const roomId = '55667788';
  const pw = 'room-share-pass-2026';
  const adminPw = 'admin-share-2026';
  let child;
  let cleanedUp = false;
  const sockets = [];

  const start = async () => {
    if (cleanedUp) throw new Error('test already cleaned up');
    const env = {
      ...process.env,
      ROOM_PORT: String(port),
      ROOM_HOST: '127.0.0.1',
      ROOM_DATA_DIR: dir,
      ROOM_PUBLIC_URL: '',
      ROOM_ID: roomId,
      ROOM_PASSWORD: pw,
      ROOM_ADMIN_PASSWORD: adminPw,
    };
    child = spawn(process.execPath, [fileURLToPath(new URL('./room.mjs', import.meta.url))], { env, windowsHide: true });
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => { throw new Error('room failed to start'); }),
    ]);
  };
  const stop = async () => {
    const proc = child;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const ended = once(proc, 'exit');
      proc.kill();
      const killTimer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }, 3000);
      killTimer.unref?.();
      try {
        await ended;
      } finally {
        clearTimeout(killTimer);
      }
    }
  };
  t.after(async () => {
    cleanedUp = true;
    for (const ws of sockets) ws.terminate();
    await stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await start();

  // Authenticate host via /api/host/unlock
  const unlockHost = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ password: adminPw }),
  });
  assert.equal(unlockHost.status, 200);
  const hostCookie = unlockHost.headers.getSetCookie()[0].split(';')[0];

  // Default state on /api/host/state & /api/room
  const initHost = await (await fetch(origin + '/api/host/state', { headers: { cookie: hostCookie } })).json();
  assert.equal(initHost.screenShare.allowClientShare, false);
  assert.equal(initHost.screenShare.maxBandwidthMbps, 15);
  assert.equal(initHost.screenShare.maxBitrateMbps, 2.5);
  assert.equal(initHost.screenShare.transport, 'p2p');

  // Out-of-bounds limits and <8-char password are rejected with HTTP 400 (S6)
  for (const bad of [
    { maxBandwidthMbps: 7.0 },
    { maxBandwidthMbps: 101 },
    { maxBitrateMbps: 1.0 },
    { maxBitrateMbps: 10.5 },
    { password: '1234567' },
  ]) {
    const badRes = await fetch(origin + '/api/host/screen-share/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
      body: JSON.stringify(bad),
    });
    assert.equal(badRes.status, 400);
  }

  // Proxied requests without host cookie cannot open /ws-host-screen
  const deniedHostWs = new WebSocket(origin.replace('http', 'ws') + '/ws-host-screen', {
    headers: { origin, 'cf-connecting-ip': '203.0.113.9' },
  });
  await assert.rejects(once(deniedHostWs, 'open'));

  // Login two viewers
  const login = async (name, viewerId) => {
    const res = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId, name, password: pw, viewerId }),
    });
    assert.equal(res.status, 200);
    return res.headers.getSetCookie()[0].split(';')[0];
  };
  const cookieA = await login('alice', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const cookieB = await login('bob', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

  const connectRoom = async cookie => {
    const ws = new WebSocket(origin.replace('http', 'ws') + '/ws', { headers: { cookie, origin } });
    sockets.push(ws);
    const welcome = await nextMessage(ws, m => m.type === 'welcome');
    return { ws, welcome };
  };

  const alice = await connectRoom(cookieA);
  const bob = await connectRoom(cookieB);

  // Client cannot unlock when client share is disabled
  const disabledUnlock = await fetch(origin + '/api/screen-share/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ password: 'share-secret-2026' }),
  });
  assert.equal(disabledUnlock.status, 403);

  // Host starts screen share directly over /ws-host-screen with host cookie
  const hostWs = new WebSocket(origin.replace('http', 'ws') + '/ws-host-screen', { headers: { origin, cookie: hostCookie } });
  sockets.push(hostWs);
  await once(hostWs, 'open');

  const aliceShareWait = nextMessage(alice.ws, m => m.type === 'screen-share-state' && m.active === true);
  const bobShareWait = nextMessage(bob.ws, m => m.type === 'screen-share-state' && m.active === true);
  hostWs.send(JSON.stringify({ type: 'host-screen-start', maxBandwidthMbps: 15, maxBitrateMbps: 2.5 }));
  const started = await nextMessage(hostWs, m => m.type === 'host-screen-started');
  assert.equal(started.ok, true);
  assert.equal(started.state.isHost, true);
  assert.equal(started.viewerIds.length, 2);

  const [aliceState, bobState] = await Promise.all([aliceShareWait, bobShareWait]);
  assert.equal(aliceState.sessionId, started.state.sessionId);
  assert.equal(bobState.sessionId, started.state.sessionId);

  // S9: viewer cannot send an offer, sharer cannot send an answer
  alice.ws.send(JSON.stringify({
    type: 'screen-signal',
    sessionId: started.state.sessionId,
    to: 'host',
    description: { type: 'offer', sdp: 'v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n' },
  }));
  hostWs.send(JSON.stringify({
    type: 'screen-signal',
    sessionId: started.state.sessionId,
    to: alice.welcome.selfId,
    description: { type: 'answer', sdp: 'v=0\r\no=- 9 9 IN IP4 127.0.0.1\r\n' },
  }));

  // Relay P2P offer/answer between host and alice
  const aliceOfferWait = nextMessage(alice.ws, m => m.type === 'screen-signal');
  hostWs.send(JSON.stringify({
    type: 'screen-signal',
    sessionId: started.state.sessionId,
    to: alice.welcome.selfId,
    description: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
  }));
  const gotOffer = await aliceOfferWait;
  assert.equal(gotOffer.description?.type, 'offer');
  assert.equal(gotOffer.from, 'host');

  const hostAnswerWait = nextMessage(hostWs, m => m.type === 'screen-signal');
  alice.ws.send(JSON.stringify({
    type: 'screen-signal',
    sessionId: started.state.sessionId,
    to: 'host',
    description: { type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n' },
  }));
  const gotAnswer = await hostAnswerWait;
  assert.equal(gotAnswer.description?.type, 'answer');
  assert.equal(gotAnswer.from, alice.welcome.selfId);

  // Host configures client screen sharing + separate password + 30 Mbps / 4.5 Mbps bounds
  const cfgRes = await (await fetch(origin + '/api/host/screen-share/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({
      allowClientShare: true,
      password: 'client-share-pass',
      maxBandwidthMbps: 30,
      maxBitrateMbps: 4.5,
      transport: 'p2p',
    }),
  })).json();
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.screenShare.allowClientShare, true);
  assert.equal(cfgRes.screenShare.passwordConfigured, true);
  assert.equal(JSON.stringify(cfgRes).includes('client-share-pass'), false);

  // Client cannot start while host is sharing (403 not unlocked yet, then 409 busy after unlock)
  const wrongUnlock = await fetch(origin + '/api/screen-share/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ password: 'wrong-share-pass' }),
  });
  assert.equal(wrongUnlock.status, 401);

  const okUnlock = await fetch(origin + '/api/screen-share/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ password: 'client-share-pass' }),
  });
  assert.equal(okUnlock.status, 200);

  const busyStart = await fetch(origin + '/api/screen-share/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ maxBandwidthMbps: 50, maxBitrateMbps: 8 }),
  });
  assert.equal(busyStart.status, 409);

  // S17: Host share reports actual per-share limits (15 / 2.5) instead of global defaults (30 / 4.5)
  const activeState = await (await fetch(origin + '/api/screen-share/status', { headers: { cookie: cookieA } })).json();
  assert.equal(activeState.active, true);
  assert.equal(activeState.maxBandwidthMbps, 15);
  assert.equal(activeState.maxBitrateMbps, 2.5);

  // Stop host share -> client can start with explicit peerId (S18) and gets server-capped effective limits (30 / 4.5)
  const stopWait = nextMessage(bob.ws, m => m.type === 'screen-share-state' && m.active === false);
  hostWs.send(JSON.stringify({ type: 'host-screen-stop' }));
  await stopWait;

  // S18: wrong peerId is rejected with 403
  const badPeerStart = await fetch(origin + '/api/screen-share/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ peerId: bob.welcome.selfId, maxBandwidthMbps: 50, maxBitrateMbps: 8 }),
  });
  assert.equal(badPeerStart.status, 403);

  const clientStartRes = await fetch(origin + '/api/screen-share/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieA, origin },
    body: JSON.stringify({ peerId: alice.welcome.selfId, maxBandwidthMbps: 50, maxBitrateMbps: 8 }),
  });
  assert.equal(clientStartRes.status, 200);
  const clientStart = await clientStartRes.json();
  assert.equal(clientStart.state.isHost, false);
  assert.equal(clientStart.state.sharerId, alice.welcome.selfId);
  assert.equal(clientStart.state.maxBandwidthMbps, 30);
  assert.equal(clientStart.state.maxBitrateMbps, 4.5);

  // Host force stops client share
  const aliceStoppedWait = nextMessage(alice.ws, m => m.type === 'screen-share-stopped' && m.reason === 'stopped_by_host');
  await fetch(origin + '/api/host/screen-share/stop', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({}),
  });
  await aliceStoppedWait;

  // S6: concurrent wrong unlock attempts cannot bypass 6/min rate limit
  const burst = await Promise.all(Array.from({ length: 10 }, () =>
    fetch(origin + '/api/screen-share/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieB, origin },
      body: JSON.stringify({ password: 'wrong-burst-password' }),
    })
  ));
  assert.ok(burst.some(r => r.status === 429));

  // S9: flooding screen-signal closes viewer WS with 1008
  const floodClose = once(bob.ws, 'close');
  for (let i = 0; i < 420; i++) {
    bob.ws.send(JSON.stringify({ type: 'screen-signal', sessionId: 'none', to: 'host', candidate: null }));
  }
  assert.equal((await floodClose)[0], 1008);

  // Config persists across restart without leaking plaintext password
  const stored = await readFile(path.join(dir, 'screen-share.json'), 'utf8');
  assert.equal(stored.includes('client-share-pass'), false);
  await stop();
  await start();
  const afterUnlock = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ password: adminPw }),
  });
  assert.equal(afterUnlock.status, 200);
  const afterHost = await afterUnlock.json();
  assert.equal(afterHost.screenShare.allowClientShare, true);
  assert.equal(afterHost.screenShare.passwordConfigured, true);
  assert.equal(afterHost.screenShare.maxBandwidthMbps, 30);
  assert.equal(afterHost.screenShare.maxBitrateMbps, 4.5);
});

test('tuneScreenShareSdp configures video startup/max bitrate and stereo Opus cleanly', async () => {
  const code = await readFile(fileURLToPath(new URL('../screen-share.js', import.meta.url)), 'utf8');
  const win = {};
  vm.runInNewContext(code, { window: win, navigator: {}, Math, Number, Set, Map, Array, Object, String, Boolean, RegExp, Error, Promise });
  const rawSdp = [
    'v=0',
    'o=- 123 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'm=video 9 UDP/TLS/RTP/SAVPF 96 97 98',
    'c=IN IP4 0.0.0.0',
    'a=rtpmap:96 VP9/90000',
    'a=rtpmap:97 VP8/90000',
    'a=rtpmap:98 rtx/90000',
    'a=fmtp:98 apt=96',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'c=IN IP4 0.0.0.0',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;useinbandfec=1',
  ].join('\r\n');

  const tuned = win.tuneScreenShareSdp(rawSdp, { maxBitrateBps: 4_000_000, qualityMode: 'detail' });
  assert.match(tuned, /\r\nb=AS:4000\r\nb=TIAS:4000000\r\n/);
  assert.match(tuned, /a=fmtp:96 .*x-google-start-bitrate=3000;x-google-min-bitrate=1600;x-google-max-bitrate=4000/);
  assert.match(tuned, /a=fmtp:97 .*x-google-start-bitrate=3000;x-google-min-bitrate=1600;x-google-max-bitrate=4000/);
  assert.doesNotMatch(tuned, /a=fmtp:98 .*x-google-start-bitrate/);
  assert.match(tuned, /a=fmtp:111 .*stereo=1;sprop-stereo=1;maxaveragebitrate=128000/);
});
