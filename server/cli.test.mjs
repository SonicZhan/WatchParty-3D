import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const roomScript = fileURLToPath(new URL('./room.mjs', import.meta.url));
const cliScript = fileURLToPath(new URL('./cli.mjs', import.meta.url));

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function startRoom(envOverrides) {
  const env = { ...process.env };
  delete env.ROOM_SETUP_MODE;
  delete env.ROOM_HOST_TOKEN;
  delete env.ROOM_PUBLIC_URL;
  delete env.ROOM_CAPACITY;
  delete env.ROOM_ID;
  delete env.ROOM_PASSWORD;
  delete env.ROOM_ADMIN_PASSWORD;
  delete env.GUANSAI_URL;
  delete env.GUANSAI_HOST_TOKEN;
  Object.assign(env, envOverrides);

  const child = spawn(process.execPath, [roomScript], { env, windowsHide: true });
  let out = '';
  let err = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`room start timed out. stdout=${out} stderr=${err}`));
    }, 10000);
    const onStdout = chunk => {
      out += chunk.toString();
      if (out.includes('listening')) {
        cleanup();
        resolve();
      }
    };
    const onStderr = chunk => { err += chunk.toString(); };
    const onExit = code => {
      cleanup();
      reject(new Error(`room exited early (${code}). stdout=${out} stderr=${err}`));
    };
    function cleanup() {
      clearTimeout(timer);
      child.stdout.off('data', onStdout);
      child.stderr.off('data', onStderr);
      child.off('exit', onExit);
    }
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.once('exit', onExit);
  });
  return child;
}

async function stopProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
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

function runCli(args, { env = {}, input = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const mergedEnv = { ...process.env };
    delete mergedEnv.GUANSAI_URL;
    delete mergedEnv.GUANSAI_HOST_TOKEN;
    delete mergedEnv.ROOM_HOST_TOKEN;
    delete mergedEnv.ROOM_PUBLIC_URL;
    Object.assign(mergedEnv, env);

    const child = spawn(process.execPath, [cliScript, ...args], {
      env: mergedEnv,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
    if (input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

test('Bearer auth on /api/host/* and CLI commands against live room', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-cli-test-'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let child;

  t.after(async () => {
    await stopProcess(child);
    await rm(dir, { recursive: true, force: true });
  });

  child = await startRoom({
    ROOM_DATA_DIR: dir,
    ROOM_PORT: String(port),
    ROOM_HOST: '127.0.0.1',
    ROOM_ID: '12345678',
    ROOM_PASSWORD: 'testpass123',
    ROOM_ADMIN_PASSWORD: 'adminpw1',
  });

  const hostToken = (await readFile(path.join(dir, 'host-token'), 'utf8')).trim();
  assert.ok(hostToken.length >= 16);

  // 1. Raw fetch GET /api/host/state with Bearer token
  const stateRes = await fetch(`${origin}/api/host/state`, {
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(stateRes.status, 200);
  const stateBody = await stateRes.json();
  assert.equal(stateBody.authorized, true);
  assert.equal(stateBody.room.id, '12345678');

  // 2. Raw fetch POST /api/host/capacity with Bearer, JSON, and NO Origin header
  const capRes = await fetch(`${origin}/api/host/capacity`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${hostToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ capacity: 18 }),
  });
  assert.equal(capRes.status, 200);
  assert.equal((await capRes.json()).capacity, 18);

  // 3. Regression: POST without Authorization and without Origin -> 403 invalid_origin;
  //    POST with Origin and without Cookie -> 403 host_auth_required
  const noOriginRes = await fetch(`${origin}/api/host/capacity`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ capacity: 12 }),
  });
  assert.equal(noOriginRes.status, 403);
  assert.equal((await noOriginRes.json()).error, 'invalid_origin');

  const noCookieRes = await fetch(`${origin}/api/host/capacity`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ capacity: 12 }),
  });
  assert.equal(noCookieRes.status, 403);
  assert.equal((await noCookieRes.json()).error, 'host_auth_required');

  const cliEnv = { ROOM_DATA_DIR: dir, ROOM_PORT: String(port) };

  // 5. cli status --json
  const statusRes = await runCli(['status', '--json'], { env: cliEnv });
  assert.equal(statusRes.code, 0, statusRes.stderr);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.equal(statusJson.room.id, '12345678');
  assert.equal(statusJson.room.capacity, 18);

  // 6. cli capacity 20 --json -> 0; cli capacity 99 -> non-zero
  const setCapOk = await runCli(['capacity', '20', '--json'], { env: cliEnv });
  assert.equal(setCapOk.code, 0, setCapOk.stderr);
  assert.equal(JSON.parse(setCapOk.stdout).capacity, 20);

  const setCapBad = await runCli(['capacity', '99', '--json'], { env: cliEnv });
  assert.equal(setCapBad.code, 1);
  assert.equal(JSON.parse(setCapBad.stderr).error, 'invalid_capacity');

  // 7. cli announce & cli members
  const annRes = await runCli(['announce', '测试公告', '--json'], { env: cliEnv });
  assert.equal(annRes.code, 0, annRes.stderr);
  assert.equal(JSON.parse(annRes.stdout).announcement.text, '测试公告');

  const membersRes = await runCli(['members', '--json'], { env: cliEnv });
  assert.equal(membersRes.code, 0, membersRes.stderr);
  assert.ok(Array.isArray(JSON.parse(membersRes.stdout)));

  // 8. cli kick-all without --yes -> exit 5; with --yes -> exit 0
  const kickNoYes = await runCli(['kick-all', '--json'], { env: cliEnv });
  assert.equal(kickNoYes.code, 5);
  assert.equal(JSON.parse(kickNoYes.stderr).error, 'confirmation_required');

  const kickYes = await runCli(['kick-all', '--yes', '--json'], { env: cliEnv });
  assert.equal(kickYes.code, 0, kickYes.stderr);
  assert.equal(JSON.parse(kickYes.stdout).ok, true);

  // 9. Wrong token -> exit 3; unreachable port -> exit 4
  const wrongTokenRes = await runCli(['status', '--token', 'wrong-token', '--json'], { env: cliEnv });
  assert.equal(wrongTokenRes.code, 3);
  assert.equal(JSON.parse(wrongTokenRes.stderr).error, 'invalid_host_token');

  const closedPort = await freePort();
  const connErrRes = await runCli(['status', '--url', `http://127.0.0.1:${closedPort}`, '--json'], { env: cliEnv });
  assert.equal(connErrRes.code, 4);
  assert.equal(JSON.parse(connErrRes.stderr).error, 'connection_failed');
});

test('Bearer auth shares rate limiting with host unlock (401 x6 then 429)', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-cli-ratelimit-'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let child;

  t.after(async () => {
    await stopProcess(child);
    await rm(dir, { recursive: true, force: true });
  });

  child = await startRoom({
    ROOM_DATA_DIR: dir,
    ROOM_PORT: String(port),
    ROOM_HOST: '127.0.0.1',
    ROOM_ID: '12345678',
    ROOM_PASSWORD: 'testpass123',
    ROOM_ADMIN_PASSWORD: 'adminpw1',
  });

  // 4. First 6 wrong Bearer attempts -> 401; 7th -> 429
  for (let i = 0; i < 6; i++) {
    const res = await fetch(`${origin}/api/host/state`, {
      headers: { authorization: 'Bearer invalid-token' },
    });
    assert.equal(res.status, 401, `attempt ${i + 1} should be 401`);
    assert.equal((await res.json()).error, 'invalid_host_token');
  }
  const seventh = await fetch(`${origin}/api/host/state`, {
    headers: { authorization: 'Bearer invalid-token' },
  });
  assert.equal(seventh.status, 429);
  assert.equal((await seventh.json()).error, 'rate_limited');
});

test('offline init, login, commands catalog, and starting room.mjs from init config', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'guansai-cli-init-'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let child;

  t.after(async () => {
    await stopProcess(child);
    await rm(dir, { recursive: true, force: true });
  });

  // 10. Offline init via --password-stdin
  const initRes = await runCli(
    ['init', '--data-dir', dir, '--room-id', '87654321', '--password-stdin', '--admin-password', 'adminpw2', '--json'],
    { input: 'pw12345678\n' },
  );
  assert.equal(initRes.code, 0, initRes.stderr);
  const initJson = JSON.parse(initRes.stdout);
  assert.equal(initJson.roomId, '87654321');

  const savedRoom = JSON.parse(await readFile(path.join(dir, 'room.json'), 'utf8'));
  assert.equal(savedRoom.id, '87654321');
  assert.equal(savedRoom.version, 1);
  assert.ok(/^[0-9a-f]{32}$/.test(savedRoom.salt));
  assert.ok(/^[0-9a-f]{64}$/.test(savedRoom.hash));
  assert.equal(savedRoom.ownerPassword, undefined);

  const savedAdmin = (await readFile(path.join(dir, 'admin-password'), 'utf8')).trim();
  assert.equal(savedAdmin, 'adminpw2');

  // Re-running init on existing room.json must fail without overwriting
  const reInitRes = await runCli(
    ['init', '--data-dir', dir, '--room-id', '11112222', '--json'],
  );
  assert.equal(reInitRes.code, 1);
  assert.equal(JSON.parse(reInitRes.stderr).error, 'already_initialized');

  const loginInfoRes = await runCli(['login', '--json', '--data-dir', dir]);
  assert.equal(loginInfoRes.code, 0, loginInfoRes.stderr);
  assert.equal(JSON.parse(loginInfoRes.stdout).roomId, '87654321');

  // Start room.mjs without ROOM_ID / ROOM_PASSWORD, verify /api/login accepts init credentials
  child = await startRoom({
    ROOM_DATA_DIR: dir,
    ROOM_PORT: String(port),
    ROOM_HOST: '127.0.0.1',
  });
  const loginRes = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ roomId: '87654321', name: 'cli-tester', password: 'pw12345678' }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.ok, true);
  assert.equal(loginJson.roomId, '87654321');

  // 11. cli commands --json
  const catalogRes = await runCli(['commands', '--json']);
  assert.equal(catalogRes.code, 0, catalogRes.stderr);
  const catalog = JSON.parse(catalogRes.stdout);
  assert.equal(catalog.ok, true);
  assert.ok(Array.isArray(catalog.commands));
  const statusCmd = catalog.commands.find(c => c.name === 'status');
  const kickAllCmd = catalog.commands.find(c => c.name === 'kick-all');
  assert.ok(statusCmd);
  assert.equal(statusCmd.auth, 'token');
  assert.equal(statusCmd.destructive, false);
  assert.ok(kickAllCmd);
  assert.equal(kickAllCmd.destructive, true);
});
