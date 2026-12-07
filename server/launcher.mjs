import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ICE_SERVERS, ensureCloudflared, startQuickTunnel } from './tunnel.mjs';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(serverDir, '..');
const isBundled = existsSync(path.join(appRoot, '..', 'data')) || existsSync(path.join(appRoot, '..', 'runtime'));
const bundleRoot = isBundled ? path.resolve(appRoot, '..') : appRoot;
const runtimeDir = path.resolve(process.env.WATCHPARTY_RUNTIME_DIR || path.join(bundleRoot, 'runtime'));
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

async function chooseLaunchMode() {
  const preset = process.env.LAUNCH_MODE?.trim();
  if (preset === '1' || preset === '2') {
    return { mode: preset, customPublicUrl: process.env.ROOM_PUBLIC_URL?.trim() || '' };
  }
  if (!process.stdin.isTTY) {
    return { mode: '2', customPublicUrl: process.env.ROOM_PUBLIC_URL?.trim() || '' };
  }

  console.log('');
  console.log('====================================================');
  console.log('  WatchParty-3D 一键开房启动器');
  console.log('====================================================');
  console.log('  请选择本次开房联机方式：');
  console.log('');
  console.log('  [1] 免费公网穿透开房（推荐 · Cloudflare Tunnel）');
  console.log('      · 自动下载穿透组件到 runtime 目录（首次约 53 MB）');
  console.log('      · 自动获得临时 HTTPS 域名，异地朋友可直接开麦，无需公网 IP/域名');
  console.log('');
  console.log('  [2] 公网 IP / 自有域名开房');
  console.log('      · 适合已有公网 IP + 端口映射，或已配置 HTTPS 反向代理的用户');
  console.log('====================================================');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let mode = '';
    while (mode !== '1' && mode !== '2') {
      const answer = (await rl.question('请输入数字 1 或 2 并按回车 [默认 1]: ')).trim();
      mode = answer === '' ? '1' : answer;
    }
    let customPublicUrl = '';
    if (mode === '2') {
      const rawUrl = (await rl.question('如有 HTTPS 域名请输入（例如 https://watch.example.com，直接用公网 IP 请留空回车）: ')).trim();
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === 'https:') customPublicUrl = parsed.origin;
          else console.log('  [提示] 非 https:// 地址将忽略并按直接监听模式启动。');
        } catch {
          console.log('  [提示] 地址格式无效，将按直接监听模式启动。');
        }
      }
    }
    return { mode, customPublicUrl };
  } finally {
    rl.close();
  }
}

const { mode, customPublicUrl } = await chooseLaunchMode();

let tunnel = null;
let roomHost = '0.0.0.0';
let publicOrigin = customPublicUrl;

if (mode === '1') {
  console.log('');
  const binaryPath = await ensureCloudflared({ runtimeDir });
  console.log('正在建立 Cloudflare HTTPS 穿透隧道（HTTP/2 国内优化线路）...');
  tunnel = await startQuickTunnel({
    binaryPath,
    localUrl: `http://127.0.0.1:${port}`,
  });
  publicOrigin = tunnel.url;
  roomHost = '127.0.0.1';
  console.log(`穿透隧道已就绪：${publicOrigin}`);
} else if (!publicOrigin) {
  console.log('');
  console.log('[注意] 纯 HTTP + 公网 IP 模式下浏览器出于安全限制无法开启麦克风，如需外网开麦请使用模式 [1] 或配置 HTTPS 反代。');
}

const roomEnv = {
  ...process.env,
  ROOM_SETUP_MODE: '1',
  ROOM_HOST: process.env.ROOM_HOST || roomHost,
  ROOM_PORT: String(port),
  ROOM_DATA_DIR: dataDir,
  ROOM_ICE_SERVERS: process.env.ROOM_ICE_SERVERS || DEFAULT_ICE_SERVERS,
  ...(publicOrigin ? { ROOM_PUBLIC_URL: publicOrigin } : {}),
};

console.log('');
console.log('正在启动 WatchParty-3D 影厅服务...');

const child = spawn(process.execPath, [path.join(serverDir, 'room.mjs')], {
  cwd: appRoot,
  env: roomEnv,
  stdio: 'inherit',
});

const cleanup = () => {
  tunnel?.stop();
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
};
process.once('SIGINT', cleanup);
process.once('SIGTERM', cleanup);
child.on('exit', code => {
  tunnel?.stop();
  process.exit(code ?? 0);
});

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
  console.log('====================================================');
  if (mode === '1' && tunnel) {
    console.log(`  朋友邀请地址 (HTTPS 可开麦): ${tunnel.url}${targetPath}`);
    console.log(`  房主本机管理地址           : ${localUrl}`);
    console.log('  提示：免费临时域名每次重启都会刷新；跨网/海外连国内朋友建议保持本机 P2P');
  } else if (publicOrigin) {
    console.log(`  公网访问地址 : ${publicOrigin}${targetPath}`);
    console.log(`  本机访问地址 : ${localUrl}`);
  } else {
    console.log(`  本机访问地址 : ${localUrl}`);
    for (const ip of lanAddresses()) {
      console.log(`  局域网 / IP  : http://${ip}:${port}${targetPath}`);
    }
    console.log(`  公网 IP 用户请确保路由器已映射 TCP 端口 ${port}`);
  }
  console.log('  关闭此窗口即可停止全部服务。');
  console.log('====================================================');
  openBrowser(targetPath === '/setup' ? localUrl : (publicOrigin ? `${publicOrigin}${targetPath}` : localUrl));
}
