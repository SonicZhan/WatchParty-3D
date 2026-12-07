import { spawnSync } from 'node:child_process';
import { chmod, copyFile, cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      args[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const platform = args.platform || (process.platform === 'win32' ? 'win-x64' : 'linux-x64');
if (!['win-x64', 'linux-x64'].includes(platform)) {
  throw Error('Unsupported --platform: ' + platform);
}
const version = args.version || 'v1.0.0';
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(args.out || path.join(rootDir, 'dist'));
const bundleName = `WatchParty-3D-${version}-${platform}`;
const stageDir = path.join(outDir, bundleName);
const runtimeDir = path.join(stageDir, 'runtime');
const appDir = path.join(stageDir, 'app');
const serverDst = path.join(appDir, 'server');
const dataDir = path.join(stageDir, 'data');

await rm(stageDir, { recursive: true, force: true });
await mkdir(runtimeDir, { recursive: true });
await mkdir(appDir, { recursive: true });
await mkdir(serverDst, { recursive: true });
await mkdir(dataDir, { recursive: true });

// Bundle Node runtime binary
const nodeExeName = platform === 'win32' || platform === 'win-x64' ? 'node.exe' : 'node';
await copyFile(process.execPath, path.join(runtimeDir, nodeExeName));
if (platform === 'linux-x64') {
  await chmod(path.join(runtimeDir, nodeExeName), 0o755);
}

// Copy root client files & licenses
const rootEntries = await readdir(rootDir, { withFileTypes: true });
for (const entry of rootEntries) {
  if (!entry.isFile()) continue;
  const name = entry.name;
  const keep = /\.(?:html|css|js)$/i.test(name) || name === 'LICENSE' || name === 'README.md';
  if (!keep || name.startsWith('.')) continue;
  await copyFile(path.join(rootDir, name), path.join(appDir, name));
}

// Copy assets/ and vendor/
await cp(path.join(rootDir, 'assets'), path.join(appDir, 'assets'), { recursive: true });
await cp(path.join(rootDir, 'vendor'), path.join(appDir, 'vendor'), { recursive: true });

// Copy server runtime files (excluding tests, fixtures, local state)
const serverSrc = path.join(rootDir, 'server');
const serverEntries = await readdir(serverSrc, { withFileTypes: true });
for (const entry of serverEntries) {
  const name = entry.name;
  if (entry.isDirectory()) {
    if (name === 'node_modules') {
      await cp(path.join(serverSrc, name), path.join(serverDst, name), { recursive: true });
    }
    continue;
  }
  if (!entry.isFile()) continue;
  if (name.endsWith('.test.mjs') || name.startsWith('.') || /\.(?:service|timer|ps1)$/i.test(name) || name === 'Commentary.Dockerfile') continue;
  if (/\.(?:mjs|py|txt|json)$/i.test(name) || name === 'README.md') {
    await copyFile(path.join(serverSrc, name), path.join(serverDst, name));
  }
}

if (platform === 'win-x64') {
  const bat = [
    '@echo off',
    'chcp 65001 >nul',
    'title WatchParty-3D Cinema Server',
    'cd /d "%~dp0"',
    '"%~dp0runtime\\node.exe" "%~dp0app\\server\\launcher.mjs"',
    'if errorlevel 1 (',
    '  echo.',
    '  echo [WatchParty-3D] Server exited with an error.',
    '  pause',
    ')',
    '',
  ].join('\r\n');
  await writeFile(path.join(stageDir, '启动观赛影厅.bat'), bat, 'utf8');

  const guide = [
    'WatchParty-3D 一键绿色版使用说明',
    '==================================',
    '',
    '1. 双击「启动观赛影厅.bat」，会自动启动本地影厅服务并在浏览器打开开房向导 (/setup)。',
    '2. 在网页填写房间号、入场密码、管理员密码并点击「保存配置并开启影厅」即可使用。',
    '3. 配置与房间状态保存在同级 data\\ 目录，下次启动无需重新配置。',
    '4. 联机开麦提示：浏览器仅在 localhost 或 HTTPS 页面允许使用麦克风。',
    '   如要邀请异地朋友开麦，可在安装 cloudflared 后运行：',
    '   cloudflared tunnel --url http://127.0.0.1:41732',
    '5. 默认端口 41732，可通过环境变量 ROOM_PORT 修改。',
    '',
  ].join('\r\n');
  await writeFile(path.join(stageDir, '使用说明.txt'), guide, 'utf8');

  const zipPath = path.join(outDir, `${bundleName}.zip`);
  await rm(zipPath, { force: true });
  const zipRes = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Compress-Archive -Path '${stageDir}' -DestinationPath '${zipPath}' -Force`,
  ], { stdio: 'inherit' });
  if (zipRes.status !== 0) throw Error('Failed to create zip archive');
  console.log('Built portable package:', zipPath);
} else {
  const sh = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'exec "$DIR/runtime/node" "$DIR/app/server/launcher.mjs"',
    '',
  ].join('\n');
  const shPath = path.join(stageDir, 'start.sh');
  await writeFile(shPath, sh, 'utf8');
  await chmod(shPath, 0o755);

  const tarPath = path.join(outDir, `${bundleName}.tar.gz`);
  await rm(tarPath, { force: true });
  const tarRes = spawnSync('tar', ['-czf', tarPath, '-C', outDir, bundleName], { stdio: 'inherit' });
  if (tarRes.status !== 0) throw Error('Failed to create tar.gz archive');
  console.log('Built portable package:', tarPath);
}
