import { spawn } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

export const CLOUDFLARED_VERSION = '2026.12.0';
export const CLOUDFLARED_SHA256 = Object.freeze({
  'cloudflared-windows-amd64.exe': 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
  'cloudflared-linux-amd64': '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
  'cloudflared-linux-arm64': '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
});

export const DEFAULT_ICE_SERVERS = JSON.stringify([
  {
    urls: [
      'stun:stun.miwifi.com:3478',
      'stun:stun.qq.com:3478',
      'stun:stun.chat.bilibili.com:3478',
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
    ],
  },
]);

export function cloudflaredAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    if (arch === 'x64' || arch === 'arm64') return 'cloudflared-windows-amd64.exe';
    throw Error(`Unsupported Windows arch for cloudflared: ${arch}`);
  }
  if (platform === 'linux') {
    if (arch === 'x64') return 'cloudflared-linux-amd64';
    if (arch === 'arm64') return 'cloudflared-linux-arm64';
    throw Error(`Unsupported Linux arch for cloudflared: ${arch}`);
  }
  throw Error(`Unsupported platform for cloudflared: ${platform}/${arch}`);
}

export function cloudflaredMirrors(platform = process.platform, arch = process.arch) {
  const asset = cloudflaredAsset(platform, arch);
  const official = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${asset}`;
  return [
    { name: '国内镜像 gh-proxy.com', url: `https://gh-proxy.com/${official}` },
    { name: '国内镜像 ghfast.top', url: `https://ghfast.top/${official}` },
    { name: '国内镜像 ghproxy.net', url: `https://ghproxy.net/${official}` },
    { name: 'GitHub 官方源', url: official },
  ];
}

export function validBinaryHeader(buf, platform = process.platform) {
  if (!buf || buf.length < 4) return false;
  if (platform === 'win32') return buf[0] === 0x4d && buf[1] === 0x5a; // MZ
  return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46; // \x7fELF
}

function normalizeSha256(expected) {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected.trim())) return null;
  return Buffer.from(expected.trim(), 'hex');
}

async function sha256File(filePath) {
  const hasher = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hasher.update(chunk);
  }
  return hasher.digest();
}

async function isValidBinaryFile(filePath, platform, minBytes, expectedSha256 = null) {
  let handle;
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size < minBytes) return false;
    handle = await open(filePath, 'r');
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    await handle.close();
    handle = null;
    if (bytesRead !== 4 || !validBinaryHeader(head, platform)) return false;
    const expectedBuf = normalizeSha256(expectedSha256);
    if (expectedBuf) {
      const actualBuf = await sha256File(filePath);
      if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function formatProgressBar({ received, total, speedBps }) {
  const mb = n => (n / (1024 * 1024)).toFixed(1);
  const speed = speedBps > 0 ? `${(speedBps / (1024 * 1024)).toFixed(1)} MB/s` : '-- MB/s';
  if (total > 0) {
    const ratio = Math.min(1, received / total);
    const width = 24;
    const filled = Math.round(ratio * width);
    const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
    const pct = (ratio * 100).toFixed(1).padStart(5, ' ');
    return `[${bar}] ${pct}%  ${mb(received)} / ${mb(total)} MB  (${speed})`;
  }
  return `[下载中] 已接收 ${mb(received)} MB  (${speed})`;
}

function isLoopbackHttp(parsed) {
  return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
}

async function fetchWithHttpsRedirects(initialUrl, signal) {
  let currentUrl = new URL(initialUrl);
  const initialLoopback = isLoopbackHttp(currentUrl);
  if (currentUrl.protocol !== 'https:' && !initialLoopback) {
    throw Error(`insecure_mirror_url (${currentUrl.protocol})`);
  }
  for (let hops = 0; hops <= 8; hops++) {
    const response = await fetch(currentUrl.href, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'WatchParty-3D-Launcher/1.0' },
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      const loc = response.headers.get('location');
      if (!loc) throw Error(`redirect_missing_location (${response.status})`);
      if (hops === 8) throw Error('too_many_redirects');
      const nextUrl = new URL(loc, currentUrl);
      if (nextUrl.protocol !== 'https:' && !(initialLoopback && isLoopbackHttp(nextUrl))) {
        throw Error(`insecure_redirect (${nextUrl.protocol})`);
      }
      currentUrl = nextUrl;
      continue;
    }
    return response;
  }
  throw Error('too_many_redirects');
}

async function downloadFromMirror(url, tmpPath, { platform, minBytes, expectedSha256, connectTimeoutMs, stallTimeoutMs, onProgress }) {
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(new Error('connect_timeout')), connectTimeoutMs);
  let stallTimer;
  const resetStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(new Error('stall_timeout')), stallTimeoutMs);
  };

  let out;
  try {
    const expectedBuf = normalizeSha256(expectedSha256);
    const response = await fetchWithHttpsRedirects(url, controller.signal);
    clearTimeout(connectTimer);
    if (!response.ok || !response.body) {
      throw Error(`HTTP ${response.status}`);
    }

    const total = Number(response.headers.get('content-length') || 0);
    await unlink(tmpPath).catch(() => {});
    out = createWriteStream(tmpPath, { mode: platform === 'win32' ? 0o600 : 0o755 });
    const streamError = new Promise((_, reject) => out.once('error', reject));

    const reader = response.body.getReader();
    const hasher = expectedBuf ? createHash('sha256') : null;
    let received = 0;
    let firstChecked = false;
    let headChunks = [];
    let headBytes = 0;
    const startedAt = Date.now();
    let lastEmitAt = 0;

    resetStall();
    while (true) {
      const { done, value } = await reader.read();
      resetStall();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      hasher?.update(chunk);

      if (!firstChecked) {
        headChunks.push(chunk);
        headBytes += chunk.length;
        if (headBytes >= 4) {
          const head = Buffer.concat(headChunks, headBytes);
          if (!validBinaryHeader(head, platform)) {
            throw Error('invalid_binary_header');
          }
          firstChecked = true;
          headChunks = null;
        }
      }

      if (!out.write(chunk)) {
        await Promise.race([
          new Promise(resolve => out.once('drain', resolve)),
          streamError,
        ]);
      }

      const now = Date.now();
      if (now - lastEmitAt >= 120) {
        lastEmitAt = now;
        const elapsed = Math.max(0.05, (now - startedAt) / 1000);
        onProgress?.({ received, total, speedBps: received / elapsed });
      }
    }

    clearTimeout(stallTimer);
    if (!firstChecked) throw Error('invalid_binary_header');
    if (received < minBytes) throw Error(`truncated_download (${received} < ${minBytes})`);
    if (total > 0 && received < total) throw Error(`incomplete_download (${received} < ${total})`);

    await new Promise((resolve, reject) => {
      out.end(resolve);
      out.once('error', reject);
    });
    if (expectedBuf) {
      const actualBuf = hasher.digest();
      if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        throw Error('sha256_mismatch');
      }
    }
    const elapsed = Math.max(0.05, (Date.now() - startedAt) / 1000);
    onProgress?.({ received, total: total || received, speedBps: received / elapsed, done: true });
  } catch (err) {
    clearTimeout(connectTimer);
    clearTimeout(stallTimer);
    out?.destroy();
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function ensureCloudflared({
  runtimeDir,
  platform = process.platform,
  arch = process.arch,
  mirrors = cloudflaredMirrors(platform, arch),
  minBytes = 10 * 1024 * 1024,
  expectedSha256 = CLOUDFLARED_SHA256[cloudflaredAsset(platform, arch)],
  connectTimeoutMs = 12000,
  stallTimeoutMs = 15000,
  onProgress,
  log = console.log,
} = {}) {
  await mkdir(runtimeDir, { recursive: true });
  const exeName = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const targetPath = path.join(runtimeDir, exeName);
  if (await isValidBinaryFile(targetPath, platform, minBytes, expectedSha256)) {
    return targetPath;
  }

  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  const tty = Boolean(process.stdout.isTTY);
  let lastLineAt = 0;
  const defaultProgress = state => {
    if (onProgress) onProgress(state);
    const line = `  ${formatProgressBar(state)}`;
    if (tty) {
      process.stdout.write(`\r${line}\x1b[K`);
      if (state.done) process.stdout.write('\n');
    } else if (state.done || Date.now() - lastLineAt >= 1200) {
      lastLineAt = Date.now();
      log(line);
    }
  };

  log('未检测到 cloudflared 或校验未通过，正在自动下载到 runtime 目录（优先使用国内加速节点）...');
  const errors = [];
  for (const mirror of mirrors) {
    log(`-> 尝试下载源：${mirror.name}`);
    try {
      await downloadFromMirror(mirror.url, tmpPath, {
        platform,
        minBytes,
        expectedSha256,
        connectTimeoutMs,
        stallTimeoutMs,
        onProgress: defaultProgress,
      });
      await rename(tmpPath, targetPath);
      if (platform !== 'win32') await chmod(targetPath, 0o755);
      log(`cloudflared 下载并校验完成：${targetPath}`);
      return targetPath;
    } catch (err) {
      if (tty) process.stdout.write('\n');
      errors.push(`${mirror.name}: ${err.message}`);
      log(`   [跳过] ${mirror.name} 失败 (${err.message})`);
    }
  }
  throw Error(`cloudflared 自动下载失败，所有镜像均不可用:\n  ${errors.join('\n  ')}`);
}

export function extractTunnelUrl(text) {
  if (typeof text !== 'string') return null;
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i);
  return match ? match[0].toLowerCase() : null;
}

export function isTunnelRateLimited(text) {
  return typeof text === 'string' && /429|Tunnelstore request failed|too many requests/i.test(text);
}

export function formatTunnel429Help() {
  return [
    '原因分析：Cloudflare 免费匿名临时隧道接口（trycloudflare.com）返回了 HTTP 429 请求限流。',
    '这通常是因为当前出口 IP（如机场/VPN/代理共享出口节点）或短时间内频繁重启创建了过多临时隧道。',
    '解决方法（任选其一）：',
    '  1. 关闭或切换代理节点后等待 1–3 分钟再重试；',
    '  2. 在启动菜单改选 [3] Cloudflare 固定隧道 Token（Zero Trust 免费账户即可创建，永不限 429 且域名固定）；',
    '  3. 改选 [2] 本地/局域网/公网 IP 或配合 SakuraFrp 等内网穿透启动（本地后台仍可通过 127.0.0.1 访问）。',
  ].join('\n');
}

async function runQuickTunnelAttempt({ binaryPath, localUrl, timeoutMs, onLog, spawnProc = spawn }) {
  const args = [
    'tunnel',
    '--protocol', 'http2',
    '--edge-ip-version', '4',
    '--no-autoupdate',
    '--url', localUrl,
  ];
  const proc = spawnProc(binaryPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let recentLogs = '';
  const url = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill('SIGTERM');
        const err = Error(`等待 cloudflared 分配域名超时（${timeoutMs}ms）。最近输出：\n${recentLogs.slice(-600)}`);
        err.recentLogs = recentLogs;
        reject(err);
      }
    }, timeoutMs);

    const onChunk = chunk => {
      const text = chunk.toString('utf8');
      recentLogs = (recentLogs + text).slice(-2000);
      onLog?.(text);
      if (settled) return;
      const found = extractTunnelUrl(recentLogs);
      if (found) {
        settled = true;
        clearTimeout(timer);
        resolve(found);
      }
    };
    proc.stdout?.on('data', onChunk);
    proc.stderr?.on('data', onChunk);
    proc.once('error', err => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        err.recentLogs = recentLogs;
        reject(err);
      }
    });
    proc.once('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const err = Error(`cloudflared 提前退出 (code ${code})。输出：\n${recentLogs.slice(-600)}`);
        err.recentLogs = recentLogs;
        reject(err);
      }
    });
  });

  const stop = () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
    }
  };
  return { url, process: proc, stop };
}

export async function startQuickTunnel({
  binaryPath,
  localUrl,
  timeoutMs = 30000,
  maxAttempts = 3,
  retryDelayMs = 2500,
  onLog,
  log = console.log,
  spawnProc = spawn,
} = {}) {
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await runQuickTunnelAttempt({ binaryPath, localUrl, timeoutMs, onLog, spawnProc });
    } catch (err) {
      lastError = err;
      const text = `${err?.recentLogs || ''}\n${err?.message || ''}`;
      if (attempt < attempts) {
        const waitMs = retryDelayMs * attempt;
        const reason = isTunnelRateLimited(text) ? 'Cloudflare 临时隧道限流 (429)' : 'Cloudflare 临时隧道尚未就绪';
        log?.(`${reason}，${(waitMs / 1000).toFixed(1)} 秒后进行第 ${attempt + 1}/${attempts} 次重试...`);
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      if (isTunnelRateLimited(text)) {
        const wrapped = Error(`${err.message}\n\n${formatTunnel429Help()}`);
        wrapped.code = 'CLOUDFLARE_429';
        wrapped.cause = err;
        throw wrapped;
      }
      throw err;
    }
  }
  throw lastError;
}

export async function startNamedTunnel({
  binaryPath,
  token,
  timeoutMs = 25000,
  onLog,
} = {}) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || /\s|[\p{Cc}\p{Cf}]/u.test(cleanToken)) {
    throw Error('Cloudflare 固定隧道 Token 无效，不能包含空格或控制字符。');
  }
  const args = [
    'tunnel',
    '--protocol', 'http2',
    '--edge-ip-version', '4',
    '--no-autoupdate',
    'run',
    '--token', cleanToken,
  ];
  const proc = spawn(binaryPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let recentLogs = '';
  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill('SIGTERM');
        reject(Error(`等待 Cloudflare 固定隧道连接超时（${timeoutMs}ms）。最近输出：\n${recentLogs.slice(-600)}`));
      }
    }, timeoutMs);

    const onChunk = chunk => {
      const text = chunk.toString('utf8');
      recentLogs = (recentLogs + text).slice(-2000);
      onLog?.(text);
      if (settled) return;
      if (/Registered tunnel connection|Connected to/i.test(recentLogs)) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };
    proc.stdout?.on('data', onChunk);
    proc.stderr?.on('data', onChunk);
    proc.once('error', err => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    proc.once('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(Error(`cloudflared 固定隧道提前退出 (code ${code})。输出：\n${recentLogs.slice(-600)}`));
      }
    });
  });

  const stop = () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
    }
  };
  return { process: proc, stop };
}
