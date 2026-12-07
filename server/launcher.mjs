import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(serverDir, '..');
const bundleRoot = existsSync(path.join(appRoot, '..', 'data')) ? path.resolve(appRoot, '..') : appRoot;
const dataDir = path.resolve(process.env.ROOM_DATA_DIR || path.join(bundleRoot, 'data'));
const port = Number(process.env.ROOM_PORT || 41732);

function lanAddresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) result.push(info.address);
    }
  }
  return result;
}

function openBrowser(targetUrl) {
  if (process.env.NO_OPEN_BROWSER === '1') return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', targetUrl], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [targetUrl], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

async function waitForHealth(url, child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) return false;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (res.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

const roomEnv = {
  ...process.env,
  ROOM_SETUP_MODE: '1',
  ROOM_HOST: process.env.ROOM_HOST || '0.0.0.0',
  ROOM_PORT: String(port),
  ROOM_DATA_DIR: dataDir,
};

console.log('====================================================');
console.log('  WatchParty-3D 一键启动中 / Starting Cinema Server...');
console.log('====================================================');

const child = spawn(process.execPath, [path.join(serverDir, 'room.mjs')], {
  cwd: appRoot,
  env: roomEnv,
  stdio: 'inherit',
});

const shutdown = () => {
  if (child.exitCode === null) child.kill('SIGTERM');
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
child.on('exit', code => process.exit(code ?? 0));

const ready = await waitForHealth(`http://127.0.0.1:${port}/api/health`, child);
if (ready) {
  const roomFile = path.join(dataDir, 'room.json');
  let targetPath = '/setup';
  if (existsSync(roomFile)) {
    try {
      const cfg = JSON.parse(readFileSync(roomFile, 'utf8'));
      if (cfg?.id) targetPath = `/r/${cfg.id}/`;
    } catch {}
  }
  const localUrl = `http://127.0.0.1:${port}${targetPath}`;
  console.log('');
  console.log(`  本机访问 / Local URL : ${localUrl}`);
  for (const ip of lanAddresses()) {
    console.log(`  局域网 / LAN URL    : http://${ip}:${port}${targetPath}`);
  }
  console.log('');
  console.log('  提示：若需给外网朋友开麦联机（HTTPS），可另开终端执行：');
  console.log(`        cloudflared tunnel --url http://127.0.0.1:${port}`);
  console.log('  关闭此窗口即可停止服务。');
  console.log('====================================================');
  openBrowser(localUrl);
}
