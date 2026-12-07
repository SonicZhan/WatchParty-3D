import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
  assert.match(statusJson.suggestedRoomId, /^[0-9]{8}$/);

  const roomBefore = await fetch(origin + '/api/room');
  assert.equal(roomBefore.status, 503);

  // Reject invalid setup payload
  const badRes = await fetch(origin + '/api/setup/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ roomId: '12', roomPassword: 'short', adminPassword: '123', capacity: 99, channel: 'huya' }),
  });
  assert.equal(badRes.status, 400);

  // Submit valid wizard configuration
  const okRes = await fetch(origin + '/api/setup/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      roomId: '66778899',
      roomPassword: 'wizard-room-pass-2026',
      adminPassword: 'wizard-admin-2026',
      capacity: 24,
      showName: '测试总决赛',
      channel: 'custom',
      customStream: { type: 'bili', url: '21622811', label: '测试主台' },
    }),
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.roomPath, '/r/66778899/');

  // Same process transitions smoothly to main cinema server on the same port
  const roomRes = await waitForUrl(origin + '/api/room', r => r.status === 200);
  const roomJson = await roomRes.json();
  assert.equal(roomJson.roomId, '66778899');
  assert.equal(roomJson.capacity, 24);
  assert.equal(roomJson.channel, 'custom');
  assert.equal(roomJson.customStream.url, '21622811');

  const goneSetup = await fetch(origin + '/api/setup/status');
  assert.equal(goneSetup.status, 404);

  const loginRes = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ roomId: '66778899', name: 'host', password: 'wizard-room-pass-2026' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.getSetCookie()[0].split(';')[0];

  const unlockRes = await fetch(origin + '/api/admin/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ password: 'wizard-admin-2026' }),
  });
  assert.equal(unlockRes.status, 200);

  const storedShow = JSON.parse(await readFile(path.join(dir, 'show.json'), 'utf8'));
  assert.equal(storedShow.showName, '测试总决赛');

  // Restart with ROOM_SETUP_MODE=1 skips setup wizard and opens the configured room directly
  await stop();
  start();
  const afterHealth = await waitForUrl(origin + '/api/health');
  assert.equal((await afterHealth.json()).mode, 'room');
  const afterRoom = await (await fetch(origin + '/api/room')).json();
  assert.equal(afterRoom.roomId, '66778899');
  assert.equal(afterRoom.capacity, 24);
});
