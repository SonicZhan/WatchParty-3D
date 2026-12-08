import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ICE_SERVERS, ensureCloudflared, startNamedTunnel, startQuickTunnel } from './tunnel.mjs';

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

async function promptQuestion(text) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(text)).trim();
  } finally {
    rl.close();
  }
}

function parseHttpsOrigin(raw) {
  if (!raw) return '';
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

async function chooseLaunchMode() {
  const envToken = process.env.CLOUDFLARED_TOKEN?.trim() || '';
  if (envToken) {
    return {
      mode: '3',
      customPublicUrl: parseHttpsOrigin(process.env.ROOM_PUBLIC_URL),
      tunnelToken: envToken,
    };
  }
  const preset = process.env.LAUNCH_MODE?.trim();
  if (preset === '1' || preset === '2' || preset === '3') {
    return {
      mode: preset,
      customPublicUrl: parseHttpsOrigin(process.env.ROOM_PUBLIC_URL),
      tunnelToken: '',
    };
  }
  if (!process.stdin.isTTY) {
    return { mode: '2', customPublicUrl: parseHttpsOrigin(process.env.ROOM_PUBLIC_URL), tunnelToken: '' };
  }

  console.log('');
  console.log('====================================================');
  console.log('  WatchParty-3D 一键开房启动器');
  console.log('====================================================');
  console.log('  请选择本次开房联机方式：');
  console.log('');
  console.log('  [1] 免费临时穿透开房（Cloudflare Quick Tunnel）');
  console.log('      · 免注册自动分配临时 HTTPS 域名（若代理/同 IP 频繁创建可能触发 429 限流）');
  console.log('');
  console.log('  [2] 本机 / 局域网 / 公网 IP / 自有域名或第三方穿透');
  console.log('      · 支持 SakuraFrp、Caddy、Nginx 或公网 IP 直接开房');
  console.log('');
  console.log('  [3] Cloudflare 固定隧道 Token（Zero Trust 免费，稳定无 429）');
  console.log('      · 输入自有隧道 Token，固定域名不限流、重开域名不变');
  console.log('====================================================');

  let mode = '';
  while (mode !== '1' && mode !== '2' && mode !== '3') {
    const answer = await promptQuestion('请输入数字 1、2 或 3 并按回车 [默认 1]: ');
    mode = answer === '' ? '1' : answer;
  }
  let customPublicUrl = '';
  let tunnelToken = '';
  if (mode === '2') {
    const rawUrl = await promptQuestion('如有 HTTPS 域名请输入（例如 https://watch.example.com，直接用本机/IP 请留空回车）: ');
    customPublicUrl = parseHttpsOrigin(rawUrl);
    if (rawUrl && !customPublicUrl) {
      console.log('  [提示] 非 https:// 地址将忽略并按直接监听模式启动。');
    }
  } else if (mode === '3') {
    while (!tunnelToken) {
      tunnelToken = await promptQuestion('请粘贴 Cloudflare 固定隧道 Token（回车取消改用模式 2）: ');
      if (!tunnelToken) {
        mode = '2';
        break;
      }
    }
    if (mode === '3') {
      const rawUrl = await promptQuestion('请输入该隧道绑定的 HTTPS 域名（例如 https://watch.example.com，可留空稍后在后台填写）: ');
      customPublicUrl = parseHttpsOrigin(rawUrl);
    }
  }
  return { mode, customPublicUrl, tunnelToken };
}

let { mode, customPublicUrl, tunnelToken } = await chooseLaunchMode();

let tunnel = null;
let roomHost = '0.0.0.0';
let publicOrigin = customPublicUrl;

if (mode === '1') {
  console.log('');
  const binaryPath = await ensureCloudflared({ runtimeDir });
  while (mode === '1' && !tunnel) {
    console.log('正在建立 Cloudflare HTTPS 临时隧道（HTTP/2 国内优化线路）...');
    try {
      tunnel = await startQuickTunnel({
        binaryPath,
        localUrl: `http://127.0.0.1:${port}`,
      });
      publicOrigin = tunnel.url;
      roomHost = '127.0.0.1';
      console.log(`穿透隧道已就绪：${publicOrigin}`);
    } catch (err) {
      console.error('');
      console.error(`[穿透失败] ${err.message}`);
      if (!process.stdin.isTTY) process.exit(1);
      console.log('');
      console.log('请选择下一步操作：');
      console.log('  [R] 等待 5 秒后重试免费临时隧道');
      console.log('  [T] 改用 Cloudflare 固定隧道 Token');
      console.log('  [2] 改用本机 / 局域网 / 第三方穿透（SakuraFrp 等）继续启动');
      console.log('  [Q] 退出');
      const choice = (await promptQuestion('请输入选项 [R/T/2/Q，默认 2]: ')).toUpperCase() || '2';
      if (choice === 'Q') process.exit(1);
      if (choice === 'R') {
        console.log('等待 5 秒后重试...');
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }
      if (choice === 'T') {
        const inputToken = await promptQuestion('请粘贴 Cloudflare 固定隧道 Token: ');
        if (inputToken) {
          tunnelToken = inputToken;
          const rawUrl = await promptQuestion('请输入该隧道绑定的 HTTPS 域名（可留空稍后在后台配置）: ');
          publicOrigin = parseHttpsOrigin(rawUrl);
          mode = '3';
          break;
        }
      }
      mode = '2';
      publicOrigin = '';
    }
  }
}

if (mode === '3') {
  console.log('');
  const binaryPath = await ensureCloudflared({ runtimeDir });
  console.log('正在连接 Cloudflare 固定隧道（Token）...');
  tunnel = await startNamedTunnel({
    binaryPath,
    token: tunnelToken,
  });
  roomHost = '127.0.0.1';
  console.log('Cloudflare 固定隧道已连接！');
}

if (mode === '2' && !publicOrigin) {
  console.log('');
  console.log('[提示] 纯 HTTP + 公网 IP 模式下浏览器出于安全限制无法开启麦克风；本机 127.0.0.1 或 HTTPS 反代可正常开麦。');
}

const setupToken = process.env.ROOM_SETUP_TOKEN?.trim() || randomBytes(24).toString('base64url');
const hostToken = process.env.ROOM_HOST_TOKEN?.trim() || randomBytes(24).toString('base64url');

const roomEnv = {
  ...process.env,
  ROOM_SETUP_MODE: '1',
  ROOM_SETUP_TOKEN: setupToken,
  ROOM_HOST_TOKEN: hostToken,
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
  const needsSetup = !existsSync(roomFile);
  let targetPath = '/setup';
  if (!needsSetup) {
    try {
      const cfg = JSON.parse(readFileSync(roomFile, 'utf8'));
      if (cfg?.id) targetPath = `/r/${cfg.id}/`;
    } catch {}
  }
  const setupUrl = `http://127.0.0.1:${port}/setup?token=${needsSetup ? setupToken : hostToken}`;
  const localUrl = `http://127.0.0.1:${port}${targetPath}`;
  console.log('');
  console.log('====================================================');
  console.log(`  房主后台 / 向导入口 (含一次性令牌): ${setupUrl}`);
  if ((mode === '1' || mode === '3') && tunnel && publicOrigin) {
    console.log(`  朋友邀请地址 (HTTPS 可开麦): ${publicOrigin}${targetPath}`);
    console.log(`  房主本机入口               : ${localUrl}`);
  } else if (publicOrigin) {
    console.log(`  公网访问地址 : ${publicOrigin}${targetPath}`);
    console.log(`  本机访问地址 : ${localUrl}`);
  } else {
    console.log(`  本机访问地址 : ${localUrl}`);
    for (const ip of lanAddresses()) {
      console.log(`  局域网 / IP  : http://${ip}:${port}${targetPath}`);
    }
    console.log(`  公网 IP 用户请确保路由器或内网穿透已映射 TCP 端口 ${port}`);
  }
  console.log('  关闭此窗口即可停止全部服务。');
  console.log('====================================================');
  openBrowser(needsSetup ? setupUrl : (publicOrigin ? `${publicOrigin}${targetPath}` : localUrl));
}
