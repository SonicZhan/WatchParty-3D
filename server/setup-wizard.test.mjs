import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function waitForUrl(url, pred = r => r.ok, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (pred(res)) return res;
    } catch {}
    await new Promise(r => setTimeout(r, 80));
  }
  throw Error('Timed out waiting for ' + url);
}

test('web setup wizard initializes room.json, switches seamlessly to room server, and skips setup on restart', { timeout: 18000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-setup-test-'));
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const script = fileURLToPath(new URL('./room.mjs', import.meta.url));
  let child;

  const start = () => {
    const env = { ...process.env, ROOM_SETUP_MODE: '1', ROOM_HOST: '127.0.0.1', ROOM_PORT: String(port), ROOM_DATA_DIR: dir };
    delete env.ROOM_ID;
    delete env.ROOM_PASSWORD;
    delete env.ROOM_ADMIN_PASSWORD;
    delete env.ROOM_CAPACITY;
    delete env.ROOM_PUBLIC_URL;
    child = spawn(process.execPath, [script], { env, windowsHide: true });
    return child;
  };
  const stop = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
  };
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  start();
  const health = await waitForUrl(origin + '/api/health');
  assert.equal((await health.json()).mode, 'setup');

  const page = await fetch(origin + '/setup');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /WatchParty-3D 开房向导/);

  const statusRes = await fetch(origin + '/api/setup/status');
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.needsSetup, true);
  assert.equal(statusJson.tokenRequired, true);
  assert.equal(statusJson.setupToken, undefined);
  assert.match(statusJson.suggestedRoomId, /^[0-9]{8}$/);

  // C3: setup mode must also serve /screen-share.js
  const setupScreenShare = await fetch(origin + '/screen-share.js');
  assert.equal(setupScreenShare.status, 200);

  const roomBefore = await fetch(origin + '/api/room');
  assert.equal(roomBefore.status, 503);

  const setupToken = (await readFile(path.join(dir, 'setup-token'), 'utf8')).trim();
  assert.ok(setupToken.length >= 16);

  // S2: missing/wrong setup token and invalid origin must be rejected
  const missingTokenRes = await fetch(origin + '/api/setup/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ roomId: '66778899', roomPassword: 'wizard-room-pass-2026', adminPassword: 'wizard-admin-2026', capacity: 24, channel: 'huya' }),
  });
  assert.equal(missingTokenRes.status, 403);

  const badOriginSetupRes = await fetch(origin + '/api/setup/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example.invalid' },
    body: JSON.stringify({ setupToken, roomId: '66778899', roomPassword: 'wizard-room-pass-2026', adminPassword: 'wizard-admin-2026', capacity: 24, channel: 'huya' }),
  });
  assert.equal(badOriginSetupRes.status, 403);

  // Reject invalid setup payload (with valid token)
  const badRes = await fetch(origin + '/api/setup/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ setupToken, roomId: '12', roomPassword: 'short', adminPassword: '123', capacity: 99, channel: 'huya' }),
  });
  assert.equal(badRes.status, 400);

  // Concurrent setup submissions: one succeeds (200), the other is rejected (409)
  const validBody = JSON.stringify({
    setupToken,
    roomId: '66778899',
    roomPassword: 'wizard-room-pass-2026',
    adminPassword: 'wizard-admin-2026',
    capacity: 24,
    showName: '测试总决赛',
    channel: 'custom',
    customStream: { type: 'bili', url: '21622811', label: '测试主台' },
  });
  const [okRes, raceRes] = await Promise.all([
    fetch(origin + '/api/setup/complete', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: validBody }),
    fetch(origin + '/api/setup/complete', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: validBody }),
  ]);
  const statuses = [okRes.status, raceRes.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const winner = okRes.status === 200 ? okRes : raceRes;
  const okJson = await winner.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.roomPath, '/r/66778899/');

  // Same process transitions smoothly to main cinema server on the same port
  const roomRes = await waitForUrl(origin + '/api/room', r => r.status === 200);
  const roomJson = await roomRes.json();
  assert.equal(roomJson.roomId, '66778899');
  assert.equal(roomJson.capacity, 24);
  assert.equal(roomJson.channel, 'custom');
  assert.equal(roomJson.customStream.url, '21622811');

  // Persistent host console remains available at /setup after room starts
  const statusAfter = await fetch(origin + '/api/setup/status');
  assert.equal(statusAfter.status, 200);
  const statusAfterJson = await statusAfter.json();
  assert.equal(statusAfterJson.needsSetup, false);
  assert.equal(statusAfterJson.mode, 'room');
  assert.equal(statusAfterJson.roomId, '66778899');

  const setupConsolePage = await fetch(origin + '/setup');
  assert.equal(setupConsolePage.status, 200);
  assert.match(await setupConsolePage.text(), /WatchParty-3D 服务端管理后台/);

  // S1: Socket from 127.0.0.1 with spoofed Host/Origin WITHOUT cookie MUST be denied!
  const unauthState = await (await fetch(origin + '/api/host/state', { headers: { origin } })).json();
  assert.equal(unauthState.authorized, false);
  assert.equal(unauthState.isLocalhost, false);
  assert.equal(unauthState.streams, undefined);
  assert.equal(unauthState.huyaManualUrl, undefined);

  const unauthPostBlocked = await fetch(origin + '/api/host/capacity', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ capacity: 30 }),
  });
  assert.equal(unauthPostBlocked.status, 403);

  const unauthWsDenied = new WebSocket(origin.replace('http', 'ws') + '/ws-host-screen', { headers: { origin } });
  await assert.rejects(once(unauthWsDenied, 'open'));

  // S1: Token exchange via GET /setup?token=<host-token> sets HttpOnly cookie and redirects to /setup
  const hostToken = (await readFile(path.join(dir, 'host-token'), 'utf8')).trim();
  const tokenExchange = await fetch(origin + '/setup?token=' + encodeURIComponent(hostToken), { redirect: 'manual' });
  assert.equal(tokenExchange.status, 302);
  assert.equal(tokenExchange.headers.get('location'), '/setup');
  const hostTokenCookie = tokenExchange.headers.getSetCookie()[0].split(';')[0];
  assert.match(hostTokenCookie, /^cinema_host_admin_66778899=/);

  const tokenAuthState = await (await fetch(origin + '/api/host/state', { headers: { cookie: hostTokenCookie } })).json();
  assert.equal(tokenAuthState.authorized, true);
  assert.equal(tokenAuthState.room.id, '66778899');
  assert.equal(tokenAuthState.show.showName, '测试总决赛');

  // Proxied requests (e.g. Cloudflare Tunnel) without cookie must NOT bypass admin auth
  const proxiedDenied = await (await fetch(origin + '/api/host/state', {
    headers: { 'cf-connecting-ip': '203.0.113.5' },
  })).json();
  assert.equal(proxiedDenied.authorized, false);
  assert.equal(proxiedDenied.isLocalhost, false);
  assert.equal(proxiedDenied.streams, undefined);

  const proxiedPostBlocked = await fetch(origin + '/api/host/capacity', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ capacity: 30 }),
  });
  assert.equal(proxiedPostBlocked.status, 403);

  // Remote unlock with wrong then right admin password
  const badRemoteUnlock = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'cf-connecting-ip': '203.0.113.5' },
    body: JSON.stringify({ password: 'wrong-password' }),
  });
  assert.equal(badRemoteUnlock.status, 401);

  const remoteUnlock = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'cf-connecting-ip': '203.0.113.5' },
    body: JSON.stringify({ password: 'wizard-admin-2026' }),
  });
  assert.equal(remoteUnlock.status, 200);
  let hostCookie = remoteUnlock.headers.getSetCookie()[0].split(';')[0];
  assert.match(hostCookie, /^cinema_host_admin_66778899=/);

  const proxiedAllowed = await (await fetch(origin + '/api/host/state', {
    headers: { 'cf-connecting-ip': '203.0.113.5', cookie: hostCookie },
  })).json();
  assert.equal(proxiedAllowed.authorized, true);

  // S5: /ws-host-screen closes immediately when /api/host/lock revokes auth epoch
  const liveHostWs = new WebSocket(origin.replace('http', 'ws') + '/ws-host-screen', {
    headers: { origin, cookie: hostCookie },
  });
  await once(liveHostWs, 'open');
  const lockCloseWait = once(liveHostWs, 'close');
  const lockRes = await fetch(origin + '/api/host/lock', { method: 'POST', headers: { origin, cookie: hostCookie } });
  assert.equal(lockRes.status, 200);
  assert.equal((await lockCloseWait)[0], 4003);
  assert.equal((await (await fetch(origin + '/api/host/state', { headers: { cookie: hostCookie } })).json()).authorized, false);

  // Re-unlock with admin password for remaining console operations
  const reUnlock = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ password: 'wizard-admin-2026' }),
  });
  assert.equal(reUnlock.status, 200);
  hostCookie = reUnlock.headers.getSetCookie()[0].split(';')[0];

  // Saved custom stream preset library: add + activate, add second, switch back, delete
  const addPreset1 = await (await fetch(origin + '/api/host/streams', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ label: '测试 HLS 流', type: 'hls', url: 'https://cdn.example.com/live/main.m3u8', activate: true }),
  })).json();
  assert.equal(addPreset1.ok, true);
  assert.equal(addPreset1.streams.length, 1);
  assert.equal(addPreset1.channel, 'custom');
  assert.equal(addPreset1.customStream.url, 'https://cdn.example.com/live/main.m3u8');

  const addPreset2 = await (await fetch(origin + '/api/host/streams', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ label: '测试二台', type: 'bili', url: 'https://live.bilibili.com/777888', activate: false }),
  })).json();
  assert.equal(addPreset2.streams.length, 2);

  // Switch to built-in huya, zh-official, then switch to saved preset 2 by streamId
  const switchHuya = await (await fetch(origin + '/api/host/channel', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ channel: 'huya' }),
  })).json();
  assert.equal(switchHuya.channel, 'huya');

  const switchZhOfficial = await (await fetch(origin + '/api/host/channel', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ channel: 'zh-official' }),
  })).json();
  assert.equal(switchZhOfficial.channel, 'zh-official');

  const preset2Id = addPreset2.stream.id;
  const switchPreset2 = await (await fetch(origin + '/api/host/channel', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ streamId: preset2Id }),
  })).json();
  assert.equal(switchPreset2.channel, 'custom');
  assert.equal(switchPreset2.customStream.url, '777888');

  const delPreset1 = await (await fetch(origin + '/api/host/streams/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ id: addPreset1.stream.id }),
  })).json();
  assert.equal(delPreset1.streams.length, 1);

  // Update capacity, show, announcement, room password, admin password, huya manual source
  const capRes = await (await fetch(origin + '/api/host/capacity', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ capacity: 36 }),
  })).json();
  assert.equal(capRes.capacity, 36);

  const showRes = await (await fetch(origin + '/api/host/show', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ showName: '上海淘汰赛', showNumber: '009' }),
  })).json();
  assert.equal(showRes.show.showName, '上海淘汰赛');
  assert.equal(showRes.show.showNumber, '009');

  const annRes = await (await fetch(origin + '/api/host/announcement', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ text: '欢迎来到观赛房！' }),
  })).json();
  assert.equal(annRes.announcement.text, '欢迎来到观赛房!');

  // S19: /api/host/huya-manual accepts up to 4096-char URLs (over old 3072-byte body limit)
  const longFlv = 'https://example.com/manual.flv?sig=' + 'a'.repeat(3500);
  const huyaManualSave = await (await fetch(origin + '/api/host/huya-manual', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ url: longFlv }),
  })).json();
  assert.equal(huyaManualSave.huyaManualUrl, longFlv);
  assert.match(await readFile(path.join(dir, 'huya-live-url'), 'utf8'), /manual\.flv/);
  await fetch(origin + '/api/host/huya-manual', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ url: '' }),
  });

  // Test Bilibili SESSDATA storage via /api/host/bili-auth without exposing cookie
  const biliSave = await (await fetch(origin + '/api/host/bili-auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ sessdata: 'SESSDATA=unit_test_cookie_value', skipVerify: true }),
  })).json();
  assert.equal(biliSave.ok, true);
  assert.equal(biliSave.biliAuth.configured, true);
  const stateWithBili = await (await fetch(origin + '/api/host/state', { headers: { cookie: hostCookie } })).json();
  assert.equal(stateWithBili.biliAuth.configured, true);
  assert.equal(JSON.stringify(stateWithBili).includes('unit_test_cookie_value'), false);

  const biliClear = await (await fetch(origin + '/api/host/bili-auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ clear: true }),
  })).json();
  assert.equal(biliClear.biliAuth.configured, false);

  // Test login window hideIpOption toggle and persistence across restart
  const hideIpRes = await (await fetch(origin + '/api/host/login-options', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ hideIpOption: true }),
  })).json();
  assert.equal(hideIpRes.hideIpOption, true);
  const roomHideCheck = await (await fetch(origin + '/api/room')).json();
  assert.equal(roomHideCheck.hideIpOption, true);

  // Updating room password must preserve persisted capacity (36) and hideIpOption (true)
  const roomPassRes = await fetch(origin + '/api/host/password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ password: 'new-room-pass-2026' }),
  });
  assert.equal(roomPassRes.status, 200);

  // Rotating admin password takes effect immediately and closes old /ws-host-screen connections (S5)
  const preRotateWs = new WebSocket(origin.replace('http', 'ws') + '/ws-host-screen', {
    headers: { origin, cookie: hostCookie },
  });
  await once(preRotateWs, 'open');
  const rotateCloseWait = once(preRotateWs, 'close');
  const adminPassRes = await fetch(origin + '/api/host/admin-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ password: 'rotated-admin-2026' }),
  });
  assert.equal(adminPassRes.status, 200);
  assert.equal((await rotateCloseWait)[0], 4003);
  hostCookie = adminPassRes.headers.getSetCookie()[0].split(';')[0];

  const loginRes = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ roomId: '66778899', name: 'host', password: 'new-room-pass-2026' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.getSetCookie()[0].split(';')[0];

  const oldUnlockRes = await fetch(origin + '/api/admin/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ password: 'wizard-admin-2026' }),
  });
  assert.equal(oldUnlockRes.status, 401);

  const newUnlockRes = await fetch(origin + '/api/admin/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ password: 'rotated-admin-2026' }),
  });
  assert.equal(newUnlockRes.status, 200);

  // Save & activate custom Huya presets (bare room number and full URL) and check /api/huya-stream auth
  const addHuyaBare = await (await fetch(origin + '/api/host/streams', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ label: '虎牙测试台', type: 'huya', url: '660000', activate: false }),
  })).json();
  assert.equal(addHuyaBare.ok, true);
  assert.equal(addHuyaBare.stream.type, 'huya');
  assert.equal(addHuyaBare.stream.url, '660000');

  const addHuyaUrl = await (await fetch(origin + '/api/host/streams', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ label: 'LPL 官方', type: 'huya', url: 'https://www.huya.com/lpl', activate: true }),
  })).json();
  assert.equal(addHuyaUrl.ok, true);
  assert.equal(addHuyaUrl.channel, 'custom');
  assert.equal(addHuyaUrl.customStream.type, 'huya');
  assert.equal(addHuyaUrl.customStream.url, 'lpl');

  const deniedHuyaStream = await fetch(origin + '/api/huya-stream?room=660000', { headers: { cookie } });
  assert.equal(deniedHuyaStream.status, 403);
  const unauthHuyaStream = await fetch(origin + '/api/huya-stream?room=lpl');
  assert.equal(unauthHuyaStream.status, 401);
  // Switch back to preset2 ('777888') and clean up Huya test presets so restart assertions remain unchanged
  await fetch(origin + '/api/host/channel', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ streamId: preset2Id }),
  });
  await fetch(origin + '/api/host/streams/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ id: addHuyaBare.stream.id }),
  });
  await fetch(origin + '/api/host/streams/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: hostCookie },
    body: JSON.stringify({ id: addHuyaUrl.stream.id }),
  });

  const storedShow = JSON.parse(await readFile(path.join(dir, 'show.json'), 'utf8'));
  assert.equal(storedShow.showName, '上海淘汰赛');

  // Restart with ROOM_SETUP_MODE=1 skips setup wizard and preserves updated capacity + stream presets + hideIpOption
  await stop();
  start();
  const afterHealth = await waitForUrl(origin + '/api/health');
  assert.equal((await afterHealth.json()).mode, 'room');
  const afterRoom = await (await fetch(origin + '/api/room')).json();
  assert.equal(afterRoom.roomId, '66778899');
  assert.equal(afterRoom.capacity, 36);
  assert.equal(afterRoom.hideIpOption, true);
  assert.equal(afterRoom.channel, 'custom');
  assert.equal(afterRoom.customStream.url, '777888');
  const afterUnlock = await fetch(origin + '/api/host/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ password: 'rotated-admin-2026' }),
  });
  assert.equal(afterUnlock.status, 200);
  const afterHost = await afterUnlock.json();
  assert.equal(afterHost.streams.length, 1);
  assert.equal(afterHost.streams[0].label, '测试二台');
});
