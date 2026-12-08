#!/usr/bin/env node
import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const derive = promisify(scryptCb);
const cliDir = path.dirname(fileURLToPath(import.meta.url));
const VALID_CHANNELS = new Set(['zh', 'zh-official', 'en', 'huya', 'bili1883358196']);
const VALID_STREAM_TYPES = new Set(['bili', 'huya', 'hls', 'flv', 'iframe']);

export const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  CONNECT: 4,
  CONFIRM: 5,
  RATE_LIMIT: 6,
});

export const COMMANDS = Object.freeze([
  { name: 'health', usage: 'health', description: '检查服务端健康状态（无需鉴权）', auth: 'none', destructive: false },
  { name: 'status', usage: 'status', description: '查看房间状态、频道、场次、公告、人数与地址', auth: 'token', destructive: false },
  { name: 'members', usage: 'members', description: '列出当前在线成员（ID、昵称、座位、战队、麦位）', auth: 'token', destructive: false },
  { name: 'kick', usage: 'kick <member> [--yes]', description: '踢出指定成员（支持成员 ID 或唯一精确昵称）', auth: 'token', destructive: true },
  { name: 'mute', usage: 'mute <member>', description: '禁麦指定成员（支持成员 ID 或唯一精确昵称）', auth: 'token', destructive: false },
  { name: 'unmute', usage: 'unmute <member>', description: '解除指定成员禁麦', auth: 'token', destructive: false },
  { name: 'mute-all', usage: 'mute-all', description: '全房成员禁麦', auth: 'token', destructive: false },
  { name: 'unmute-all', usage: 'unmute-all', description: '解除全房成员禁麦', auth: 'token', destructive: false },
  { name: 'kick-all', usage: 'kick-all [--yes]', description: '清空房间内全部在线成员', auth: 'token', destructive: true },
  { name: 'channel', usage: 'channel', description: '查看当前播放频道与自定义流信息', auth: 'token', destructive: false },
  { name: 'channel set', usage: 'channel set <zh|zh-official|en|huya|bili1883358196>', description: '切换内置直播频道', auth: 'token', destructive: false },
  { name: 'channel custom', usage: 'channel custom --type <bili|huya|hls|flv|iframe> --url <地址/房号> [--label <名称>]', description: '切换至自定义直播源', auth: 'token', destructive: false },
  { name: 'channel preset', usage: 'channel preset <streamId>', description: '切换至已保存的直播源预设', auth: 'token', destructive: false },
  { name: 'streams', usage: 'streams [list]', description: '列出已保存的自定义直播源预设', auth: 'token', destructive: false },
  { name: 'streams add', usage: 'streams add --type <bili|huya|hls|flv|iframe> --url <地址/房号> [--label <名称>] [--id <id>] [--activate]', description: '新增或更新直播源预设', auth: 'token', destructive: false },
  { name: 'streams remove', usage: 'streams remove <id>', description: '删除直播源预设', auth: 'token', destructive: false },
  { name: 'show set', usage: 'show set <场次名称> [场次编号]', description: '更新门票场次名称与编号', auth: 'token', destructive: false },
  { name: 'capacity', usage: 'capacity <1-50>', description: '修改并持久化房间人数上限（1–50）', auth: 'token', destructive: false },
  { name: 'announce', usage: 'announce <文本> | announce --clear', description: '发布或清空全房顶部公告', auth: 'token', destructive: false },
  { name: 'public-url', usage: 'public-url <https://...> | public-url --clear', description: '设置或清除对外 HTTPS 分享地址', auth: 'token', destructive: false },
  { name: 'room-password', usage: 'room-password [<新密码>|--stdin] [--yes]', description: '修改房间入场密码（至少 8 字符）', auth: 'token', destructive: true },
  { name: 'admin-password', usage: 'admin-password [<新密码>|--stdin] [--yes]', description: '修改管理员密码（至少 6 字符）', auth: 'token', destructive: true },
  { name: 'chat clear', usage: 'chat clear [--yes]', description: '清空房间聊天记录', auth: 'token', destructive: true },
  { name: 'huya-manual', usage: 'huya-manual <https://...flv> | huya-manual --clear', description: '设置或清除虎牙手动备用 FLV 链接', auth: 'token', destructive: false },
  { name: 'bili-auth status', usage: 'bili-auth status', description: '查看 B 站 SESSDATA 凭据状态', auth: 'token', destructive: false },
  { name: 'bili-auth set', usage: 'bili-auth set [<SESSDATA>|--stdin] [--skip-verify]', description: '保存（并默认校验）B 站 SESSDATA', auth: 'token', destructive: false },
  { name: 'bili-auth clear', usage: 'bili-auth clear [--yes]', description: '清除已保存的 B 站凭据', auth: 'token', destructive: true },
  { name: 'hide-ip', usage: 'hide-ip <on|off>', description: '开启或关闭登录窗隐藏 IP 选项', auth: 'token', destructive: false },
  { name: 'screen-share stop', usage: 'screen-share stop', description: '立即停止当前屏幕共享', auth: 'token', destructive: false },
  { name: 'lock', usage: 'lock [--yes]', description: '吊销所有已登录后台 Cookie 会话并断开宿主共享 WS', auth: 'token', destructive: true },
  { name: 'api', usage: 'api <METHOD> </api/...> [--data <json>]', description: '原样调用服务端 /api/* 接口的通用兜底入口', auth: 'token', destructive: false },
  { name: 'login', usage: 'login', description: '离线读取数据目录，输出房号、访问地址与入场密码提示', auth: 'offline', destructive: false },
  { name: 'token', usage: 'token [--link]', description: '离线查看 host-token 文件路径或生成 /setup?token=... 链接', auth: 'offline', destructive: false },
  { name: 'init', usage: 'init --room-id <6-12位数字> [--password <密码>|--password-stdin] [--admin-password <密码>] [--capacity <1-50>] [--public-url <https://...>]', description: '无界面离线初始化房间配置文件（room.json / admin-password）', auth: 'offline', destructive: false },
  { name: 'commands', usage: 'commands [--json]', description: '输出可供 Agent 发现的命令目录', auth: 'none', destructive: false },
  { name: 'help', usage: 'help [command]', description: '显示命令行帮助信息', auth: 'none', destructive: false },
]);

class CliError extends Error {
  constructor(code, error, message, status = undefined, extra = undefined) {
    super(message);
    this.code = code;
    this.error = error;
    this.status = status;
    this.extra = extra;
  }
}

function formatDuration(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h || d) parts.push(`${h}h`);
  if (m || h || d) parts.push(`${m}m`);
  parts.push(`${rem}s`);
  return parts.join(' ');
}

function padCell(value, width) {
  const text = String(value ?? '');
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function formatTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max(String(h).length, ...rows.map(r => String(r[i] ?? '').length)));
  const lines = [
    headers.map((h, i) => padCell(h, widths[i])).join('  '),
    widths.map(w => '-'.repeat(w)).join('  '),
  ];
  for (const row of rows) {
    lines.push(row.map((cell, i) => padCell(cell, widths[i])).join('  '));
  }
  return lines.join('\n');
}

async function readStdinFirstLine(stdin) {
  const chunks = [];
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text.split(/\r?\n/)[0].replace(/[\r\n]+$/, '');
}

async function readOptional(filePath) {
  try {
    return await readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function resolveDataDir(values, env) {
  return path.resolve(values['data-dir'] || env.ROOM_DATA_DIR || path.join(cliDir, '.local'));
}

function resolveBaseUrl(values, env, fallbackOrigin = null) {
  const raw = values.url || env.GUANSAI_URL;
  if (raw) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new CliError(EXIT.USAGE, 'invalid_url', `无效的服务地址: ${raw}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CliError(EXIT.USAGE, 'invalid_url', `服务地址必须为 http:// 或 https://: ${raw}`);
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  if (fallbackOrigin) return fallbackOrigin.replace(/\/+$/, '');
  const port = env.ROOM_PORT || '41732';
  return `http://127.0.0.1:${port}`;
}

async function resolveToken(values, env, dataDir) {
  if (typeof values.token === 'string' && values.token.trim()) return values.token.trim();
  if (typeof env.GUANSAI_HOST_TOKEN === 'string' && env.GUANSAI_HOST_TOKEN.trim()) return env.GUANSAI_HOST_TOKEN.trim();
  if (typeof env.ROOM_HOST_TOKEN === 'string' && env.ROOM_HOST_TOKEN.trim()) return env.ROOM_HOST_TOKEN.trim();
  const tokenFile = values['token-file'] ? path.resolve(values['token-file']) : path.join(dataDir, 'host-token');
  const raw = await readOptional(tokenFile);
  if (raw && raw.trim()) return raw.trim();
  throw new CliError(
    EXIT.AUTH,
    'missing_host_token',
    `未找到后台令牌，请通过 --token / GUANSAI_HOST_TOKEN / --token-file 提供，或确认服务已生成 ${tokenFile}`,
  );
}

async function confirmDestructive({ yes, json, stdin, stderr, promptText }) {
  if (yes) return;
  if (!stdin?.isTTY || json) {
    throw new CliError(EXIT.CONFIRM, 'confirmation_required', `${promptText}属于高风险操作，请追加 --yes (-y) 确认执行`);
  }
  const rl = createInterface({ input: stdin, output: stderr });
  try {
    const answer = (await rl.question(`${promptText}？确认执行？[y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new CliError(EXIT.CONFIRM, 'cancelled', '已取消操作');
    }
  } finally {
    rl.close();
  }
}

function renderHelp(topic) {
  if (topic) {
    const matches = COMMANDS.filter(c => c.name === topic || c.name.startsWith(topic + ' '));
    if (matches.length > 0) {
      const lines = ['用法与说明:', ''];
      for (const cmd of matches) {
        lines.push(`  ${cmd.usage}`);
        lines.push(`    ${cmd.description}（鉴权: ${cmd.auth}${cmd.destructive ? ', 高风险需 --yes' : ''}）`);
      }
      return lines.join('\n');
    }
  }
  const rows = COMMANDS.map(c => [c.usage, c.description]);
  return [
    'WatchParty-3D 服务端命令行工具 (server/cli.mjs)',
    '',
    '全局选项:',
    '  --url <base>        服务端基址（默认 http://127.0.0.1:${ROOM_PORT||41732}，或 GUANSAI_URL）',
    '  --token <token>     后台令牌（或 GUANSAI_HOST_TOKEN / ROOM_HOST_TOKEN）',
    '  --token-file <path> 指定令牌文件（默认 <data-dir>/host-token）',
    '  --data-dir <dir>    指定数据目录（默认 ROOM_DATA_DIR 或 server/.local）',
    '  --json              以单个 JSON 文档输出（适合脚本与 Agent 调用）',
    '  -y, --yes           跳过危险操作确认',
    '  -h, --help          显示帮助',
    '',
    '退出码:',
    '  0 成功 | 1 服务端/常规错误 | 2 用法错误 | 3 鉴权失败 | 4 连接失败 | 5 缺少 --yes 确认 | 6 请求限流',
    '',
    '可用命令:',
    formatTable(['命令用法', '说明'], rows),
  ].join('\n');
}

function renderStatus(state) {
  const r = state.room || {};
  const ch = state.channel === 'custom' && state.customStream
    ? `custom (${state.customStream.type}: ${state.customStream.label} -> ${state.customStream.url})`
    : state.channel;
  const show = state.show ? `${state.show.showName} #${state.show.showNumber}` : '-';
  const ann = state.announcement?.text ? `${state.announcement.text} (${state.announcement.from || '后台'})` : '无';
  const bili = state.biliAuth?.configured ? `已配置 (${state.biliAuth.uname || '未知账号'})` : '未配置';
  const lines = [
    `房号:       ${r.id}`,
    `在线人数:   ${r.count} / ${r.capacity}`,
    `当前频道:   ${ch}`,
    `场次门票:   ${show}`,
    `运行时长:   ${formatDuration(r.uptimeSec)}`,
    `公网地址:   ${r.publicUrl || '未设置'}`,
    `局域网地址: ${(r.lanUrls && r.lanUrls.length) ? r.lanUrls.join(', ') : '无'}`,
    `全房公告:   ${ann}`,
    `B 站登录态: ${bili}`,
    `聊天条数:   ${state.chatCount ?? 0}`,
  ];
  return lines.join('\n');
}

function renderMembers(members) {
  if (!members || members.length === 0) return '当前房间暂无在线成员。';
  const rows = members.map(m => [
    m.id,
    m.name,
    m.seat || '-',
    m.team || '-',
    m.micOpen ? '开麦' : '关麦',
    m.muted ? '已禁麦' : '正常',
  ]);
  return formatTable(['ID', '昵称', '座位', '战队', '麦克风', '房管状态'], rows);
}

function renderStreams(streams) {
  if (!streams || streams.length === 0) return '暂无已保存的自定义直播源预设。';
  const rows = streams.map(s => [s.id, s.type, s.label, s.url]);
  return formatTable(['ID', '类型', '名称', '地址/房号'], rows);
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const stdin = io.stdin || process.stdin;
  const env = io.env || process.env;

  const writeOut = text => stdout.write(text.endsWith('\n') ? text : text + '\n');
  const writeErr = text => stderr.write(text.endsWith('\n') ? text : text + '\n');

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        url: { type: 'string' },
        token: { type: 'string' },
        'token-file': { type: 'string' },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        yes: { type: 'boolean', short: 'y', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        type: { type: 'string' },
        label: { type: 'string' },
        id: { type: 'string' },
        activate: { type: 'boolean', default: false },
        clear: { type: 'boolean', default: false },
        stdin: { type: 'boolean', default: false },
        'skip-verify': { type: 'boolean', default: false },
        data: { type: 'string' },
        link: { type: 'boolean', default: false },
        'room-id': { type: 'string' },
        password: { type: 'string' },
        'password-stdin': { type: 'boolean', default: false },
        'admin-password': { type: 'string' },
        capacity: { type: 'string' },
        'public-url': { type: 'string' },
      },
    });
  } catch (err) {
    const msg = err.message || '参数解析失败';
    if (argv.includes('--json')) {
      writeErr(JSON.stringify({ ok: false, error: 'invalid_arguments', message: msg }));
    } else {
      writeErr(`参数错误: ${msg}`);
    }
    return EXIT.USAGE;
  }

  const { values, positionals } = parsed;
  const json = Boolean(values.json);
  const cmd = positionals[0];

  try {
    if (values.help || !cmd || cmd === 'help') {
      const topic = cmd === 'help' ? positionals.slice(1).join(' ').trim() : '';
      if (json && !cmd) {
        writeOut(JSON.stringify({ ok: true, commands: COMMANDS }, null, 2));
      } else {
        writeOut(renderHelp(topic));
      }
      return EXIT.OK;
    }

    if (cmd === 'commands') {
      if (json) {
        writeOut(JSON.stringify({ ok: true, commands: COMMANDS }, null, 2));
      } else {
        writeOut(renderHelp(''));
      }
      return EXIT.OK;
    }

    const dataDir = resolveDataDir(values, env);

    async function api(method, reqPath, reqBody = undefined, { useAuth = true } = {}) {
      const baseUrl = resolveBaseUrl(values, env);
      const headers = { accept: 'application/json' };
      if (useAuth) {
        const token = await resolveToken(values, env, dataDir);
        headers.authorization = `Bearer ${token}`;
      }
      let payload;
      if (method !== 'GET' && method !== 'HEAD') {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(reqBody === undefined ? {} : reqBody);
      }
      let res;
      try {
        res = await fetch(baseUrl + reqPath, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        throw new CliError(EXIT.CONNECT, 'connection_failed', `无法连接服务端 (${baseUrl}): ${err.message || err}`);
      }
      const text = await res.text();
      let parsedBody = null;
      try { parsedBody = text ? JSON.parse(text) : {}; } catch {}
      if (!res.ok) {
        const errCode = parsedBody?.error || `http_${res.status}`;
        const msg = parsedBody?.message || parsedBody?.error || `服务端返回 HTTP ${res.status}`;
        let exitCode = EXIT.ERROR;
        if (res.status === 401 || res.status === 403) exitCode = EXIT.AUTH;
        else if (res.status === 429) exitCode = EXIT.RATE_LIMIT;
        throw new CliError(exitCode, errCode, msg, res.status, parsedBody);
      }
      return parsedBody ?? {};
    }

    async function resolveMemberId(target) {
      if (!target) throw new CliError(EXIT.USAGE, 'missing_member', '请指定成员 ID 或昵称');
      const state = await api('GET', '/api/host/state');
      const list = Array.isArray(state.members) ? state.members : [];
      const byId = list.find(m => m.id === target);
      if (byId) return byId;
      const byName = list.filter(m => m.name === target);
      if (byName.length === 1) return byName[0];
      if (byName.length > 1) {
        const candidates = byName.map(m => `${m.id} (${m.name}, 座位 ${m.seat || '-'})`).join('; ');
        throw new CliError(EXIT.USAGE, 'ambiguous_member', `昵称 "${target}" 匹配到多个在线成员，请改用成员 ID: ${candidates}`);
      }
      throw new CliError(EXIT.ERROR, 'member_not_found', `未找到成员: ${target}`);
    }

    function output(data, humanText) {
      if (json) writeOut(JSON.stringify(data, null, 2));
      else writeOut(humanText);
      return EXIT.OK;
    }

    // --- 无需鉴权在线命令 ---
    if (cmd === 'health') {
      const data = await api('GET', '/api/health', undefined, { useAuth: false });
      return output(data, `服务健康: ok=${Boolean(data.ok)}, mode=${data.mode || 'unknown'}`);
    }

    // --- 离线命令 ---
    if (cmd === 'login') {
      const configRaw = await readOptional(path.join(dataDir, 'room.json'));
      if (!configRaw) {
        throw new CliError(EXIT.ERROR, 'room_not_initialized', `未找到房间配置文件: ${path.join(dataDir, 'room.json')}`);
      }
      const cfg = JSON.parse(configRaw);
      let fallbackOrigin = null;
      if (env.ROOM_PUBLIC_URL) {
        try { fallbackOrigin = new URL(env.ROOM_PUBLIC_URL).origin; } catch {}
      } else if (typeof cfg.publicOrigin === 'string' && cfg.publicOrigin.startsWith('https://')) {
        fallbackOrigin = cfg.publicOrigin;
      }
      const baseUrl = resolveBaseUrl(values, env, fallbackOrigin);
      const info = {
        roomId: cfg.id,
        url: `${baseUrl}/r/${cfg.id}/`,
        password: cfg.ownerPassword || '(由房主在初始化时自行设定)',
      };
      return output(info, `房号: ${info.roomId}\n地址: ${info.url}\n密码: ${info.password}`);
    }

    if (cmd === 'token') {
      const tokenFile = values['token-file'] ? path.resolve(values['token-file']) : path.join(dataDir, 'host-token');
      const raw = await readOptional(tokenFile);
      const exists = Boolean(raw && raw.trim());
      if (!values.link) {
        return output({ tokenFile, exists }, exists ? tokenFile : `${tokenFile}（尚未生成）`);
      }
      const token = await resolveToken(values, env, dataDir);
      let fallbackOrigin = null;
      const configRaw = await readOptional(path.join(dataDir, 'room.json'));
      if (env.ROOM_PUBLIC_URL) {
        try { fallbackOrigin = new URL(env.ROOM_PUBLIC_URL).origin; } catch {}
      } else if (configRaw) {
        try {
          const cfg = JSON.parse(configRaw);
          if (typeof cfg.publicOrigin === 'string' && cfg.publicOrigin.startsWith('https://')) {
            fallbackOrigin = cfg.publicOrigin;
          }
        } catch {}
      }
      const baseUrl = resolveBaseUrl(values, env, fallbackOrigin);
      const linkUrl = `${baseUrl}/setup?token=${encodeURIComponent(token)}`;
      writeErr('警告：该链接包含后台最高权限令牌，请勿外传或写入日志。');
      return output({ tokenFile, url: linkUrl }, linkUrl);
    }

    if (cmd === 'init') {
      const roomId = String(values['room-id'] || '').trim();
      if (!/^[0-9]{6,12}$/.test(roomId)) {
        throw new CliError(EXIT.USAGE, 'invalid_room_id', '请通过 --room-id 提供 6–12 位数字房号');
      }
      const configFile = path.join(dataDir, 'room.json');
      const exists = await stat(configFile).then(() => true, err => {
        if (err.code === 'ENOENT') return false;
        throw err;
      });
      if (exists) {
        throw new CliError(EXIT.ERROR, 'already_initialized', `房间配置文件已存在，拒绝覆盖: ${configFile}`);
      }

      let password = '';
      let generated = false;
      if (values['password-stdin']) {
        password = await readStdinFirstLine(stdin);
      } else if (typeof values.password === 'string') {
        writeErr('提示：命令行参数中的密钥或口令可能留在 shell 历史记录中，建议改用 --password-stdin。');
        password = values.password;
      } else {
        password = randomBytes(15).toString('base64url');
        generated = true;
      }
      if (password.length < 8 || Buffer.byteLength(password) > 256) {
        throw new CliError(EXIT.USAGE, 'invalid_password', '房间入场密码需至少 8 字符且不超过 256 字节');
      }

      let adminPassword = null;
      if (typeof values['admin-password'] === 'string') {
        writeErr('提示：命令行参数中的管理员密码可能留在 shell 历史记录中。');
        adminPassword = values['admin-password'];
        if (adminPassword.length < 6 || Buffer.byteLength(adminPassword) > 256) {
          throw new CliError(EXIT.USAGE, 'invalid_admin_password', '管理员密码需至少 6 字符且不超过 256 字节');
        }
      }

      let capacity;
      if (values.capacity !== undefined) {
        capacity = Number(values.capacity);
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 50) {
          throw new CliError(EXIT.USAGE, 'invalid_capacity', '人数上限必须为 1 至 50 的整数');
        }
      }

      let publicOrigin = null;
      if (typeof values['public-url'] === 'string' && values['public-url'].trim()) {
        let parsedUrl;
        try { parsedUrl = new URL(values['public-url'].trim()); } catch {}
        if (!parsedUrl || parsedUrl.protocol !== 'https:') {
          throw new CliError(EXIT.USAGE, 'invalid_public_url', '公网访问地址必须为合法的 https:// URL');
        }
        publicOrigin = parsedUrl.origin;
      }

      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      const salt = randomBytes(16).toString('hex');
      const hash = (await derive(password, salt, 32)).toString('hex');
      const nextConfig = {
        version: 1,
        id: roomId,
        salt,
        hash,
        ...(capacity !== undefined ? { capacity } : {}),
        ...(publicOrigin ? { publicOrigin } : {}),
        ...(generated ? { ownerPassword: password } : {}),
      };
      const tempConfig = `${configFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(tempConfig, JSON.stringify(nextConfig), { flag: 'wx', mode: 0o600 });
      try {
        await rename(tempConfig, configFile);
      } finally {
        await unlink(tempConfig).catch(() => {});
      }

      if (adminPassword !== null) {
        const adminFile = path.join(dataDir, 'admin-password');
        const tempAdmin = `${adminFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        await writeFile(tempAdmin, adminPassword + '\n', { flag: 'wx', mode: 0o600 });
        try {
          await rename(tempAdmin, adminFile);
        } finally {
          await unlink(tempAdmin).catch(() => {});
        }
      }

      const baseUrl = resolveBaseUrl(values, env, publicOrigin);
      const info = {
        roomId,
        url: `${baseUrl}/r/${roomId}/`,
        password: generated ? password : '(由房主在初始化时自行设定)',
      };
      return output(info, `房间初始化完成:\n房号: ${info.roomId}\n地址: ${info.url}\n密码: ${info.password}`);
    }

    // --- 需要后台 Bearer Token 的在线命令 ---
    if (cmd === 'status') {
      const data = await api('GET', '/api/host/state');
      return output(data, renderStatus(data));
    }

    if (cmd === 'members') {
      const data = await api('GET', '/api/host/state');
      const members = Array.isArray(data.members) ? data.members : [];
      return output(members, renderMembers(members));
    }

    if (cmd === 'kick' || cmd === 'mute' || cmd === 'unmute') {
      const target = positionals[1];
      if (!target) throw new CliError(EXIT.USAGE, 'missing_member', `用法: ${cmd} <member>`);
      if (cmd === 'kick') {
        await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: `踢出成员 ${target}` });
      }
      const member = await resolveMemberId(target);
      const data = await api('POST', '/api/host/member', { action: cmd, memberId: member.id });
      const label = cmd === 'kick' ? '已踢出' : (cmd === 'mute' ? '已禁麦' : '已解除禁麦');
      return output(data, `${label}: ${member.name} (${member.id})`);
    }

    if (cmd === 'mute-all' || cmd === 'unmute-all' || cmd === 'kick-all') {
      if (cmd === 'kick-all') {
        await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '清空房间内全部在线成员' });
      }
      const data = await api('POST', '/api/host/member', { action: cmd });
      const msg = cmd === 'kick-all'
        ? `已清空成员，共踢出 ${data.kicked ?? 0} 人`
        : (cmd === 'mute-all' ? '已全房禁麦' : '已解除全房禁麦');
      return output(data, msg);
    }

    if (cmd === 'channel') {
      const sub = positionals[1];
      if (!sub) {
        const state = await api('GET', '/api/host/state');
        const info = { channel: state.channel, customStream: state.customStream };
        const text = state.channel === 'custom' && state.customStream
          ? `当前频道: custom (${state.customStream.type}: ${state.customStream.label} -> ${state.customStream.url})`
          : `当前频道: ${state.channel}`;
        return output(info, text);
      }
      if (sub === 'set') {
        const ch = positionals[2];
        if (!VALID_CHANNELS.has(ch)) {
          throw new CliError(EXIT.USAGE, 'invalid_channel', `无效频道 "${ch || ''}"，可选: ${[...VALID_CHANNELS].join(', ')}`);
        }
        const data = await api('POST', '/api/host/channel', { channel: ch });
        return output(data, `已切换频道至: ${data.channel}`);
      }
      if (sub === 'custom') {
        if (!VALID_STREAM_TYPES.has(values.type) || !values.url) {
          throw new CliError(EXIT.USAGE, 'invalid_custom_stream', '用法: channel custom --type <bili|huya|hls|flv|iframe> --url <地址/房号> [--label <名称>]');
        }
        const customStream = { type: values.type, url: values.url, ...(values.label ? { label: values.label } : {}) };
        const data = await api('POST', '/api/host/channel', { channel: 'custom', customStream });
        return output(data, `已切换至自定义源: ${data.customStream?.label || ''} (${data.customStream?.url || ''})`);
      }
      if (sub === 'preset') {
        const streamId = positionals[2];
        if (!streamId) throw new CliError(EXIT.USAGE, 'missing_stream_id', '用法: channel preset <streamId>');
        const data = await api('POST', '/api/host/channel', { streamId });
        return output(data, `已切换至预设: ${data.customStream?.label || streamId}`);
      }
      throw new CliError(EXIT.USAGE, 'unknown_subcommand', `未知 channel 子命令: ${sub}`);
    }

    if (cmd === 'streams') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const state = await api('GET', '/api/host/state');
        const list = Array.isArray(state.streams) ? state.streams : [];
        return output(list, renderStreams(list));
      }
      if (sub === 'add') {
        if (!VALID_STREAM_TYPES.has(values.type) || !values.url) {
          throw new CliError(EXIT.USAGE, 'invalid_custom_stream', '用法: streams add --type <bili|huya|hls|flv|iframe> --url <地址/房号> [--label <名称>] [--id <id>] [--activate]');
        }
        const payload = {
          type: values.type,
          url: values.url,
          ...(values.label ? { label: values.label } : {}),
          ...(values.id ? { id: values.id } : {}),
          ...(values.activate ? { activate: true } : {}),
        };
        const data = await api('POST', '/api/host/streams', payload);
        return output(data, `已保存直播源预设: ${data.stream?.id} (${data.stream?.label})`);
      }
      if (sub === 'remove') {
        const id = positionals[2];
        if (!id) throw new CliError(EXIT.USAGE, 'missing_stream_id', '用法: streams remove <id>');
        const data = await api('POST', '/api/host/streams/delete', { id });
        return output(data, `已删除直播源预设: ${id}`);
      }
      throw new CliError(EXIT.USAGE, 'unknown_subcommand', `未知 streams 子命令: ${sub}`);
    }

    if (cmd === 'show') {
      const sub = positionals[1];
      if (sub !== 'set' || !positionals[2]) {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: show set <场次名称> [场次编号]');
      }
      const payload = { showName: positionals[2], ...(positionals[3] !== undefined ? { showNumber: positionals[3] } : {}) };
      const data = await api('POST', '/api/host/show', payload);
      return output(data, `已更新场次: ${data.show?.showName} #${data.show?.showNumber}`);
    }

    if (cmd === 'capacity') {
      const rawCap = positionals[1];
      const n = Number(rawCap);
      if (rawCap === undefined || !Number.isInteger(n)) {
        throw new CliError(EXIT.USAGE, 'invalid_capacity', '用法: capacity <1-50>');
      }
      const data = await api('POST', '/api/host/capacity', { capacity: n });
      return output(data, `已更新房间人数上限: ${data.capacity}`);
    }

    if (cmd === 'announce') {
      const text = values.clear ? '' : positionals.slice(1).join(' ');
      if (!values.clear && !positionals[1]) {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: announce <文本> | announce --clear');
      }
      const data = await api('POST', '/api/host/announcement', { text });
      return output(data, values.clear ? '已清空全房公告' : `已发布公告: ${data.announcement?.text || ''}`);
    }

    if (cmd === 'public-url') {
      const publicUrl = values.clear ? '' : positionals[1];
      if (!values.clear && !publicUrl) {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: public-url <https://...> | public-url --clear');
      }
      const data = await api('POST', '/api/host/public-url', { publicUrl });
      return output(data, data.publicUrl ? `已设置公网地址: ${data.publicUrl}` : '已清除公网地址');
    }

    if (cmd === 'room-password') {
      let pw = '';
      if (values.stdin) {
        pw = await readStdinFirstLine(stdin);
      } else if (positionals[1] !== undefined) {
        writeErr('提示：命令行参数中的密码可能留在 shell 历史记录中，建议改用 --stdin。');
        pw = positionals[1];
      } else {
        throw new CliError(EXIT.USAGE, 'missing_password', '用法: room-password [<新密码>|--stdin] [--yes]');
      }
      await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '修改房间入场密码' });
      const data = await api('POST', '/api/host/password', { password: pw });
      return output(data, '已更新房间入场密码');
    }

    if (cmd === 'admin-password') {
      let pw = '';
      if (values.stdin) {
        pw = await readStdinFirstLine(stdin);
      } else if (positionals[1] !== undefined) {
        writeErr('提示：命令行参数中的管理员密码可能留在 shell 历史记录中，建议改用 --stdin。');
        pw = positionals[1];
      } else {
        throw new CliError(EXIT.USAGE, 'missing_password', '用法: admin-password [<新密码>|--stdin] [--yes]');
      }
      await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '修改管理员密码' });
      const data = await api('POST', '/api/host/admin-password', { password: pw });
      return output(data, '已更新管理员密码并吊销旧后台 Cookie 会话');
    }

    if (cmd === 'chat') {
      if (positionals[1] !== 'clear') {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: chat clear [--yes]');
      }
      await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '清空房间聊天记录' });
      const data = await api('POST', '/api/host/chat/clear', {});
      return output(data, `已清空聊天记录，当前条数: ${data.chatCount ?? 0}`);
    }

    if (cmd === 'huya-manual') {
      const url = values.clear ? '' : positionals[1];
      if (!values.clear && !url) {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: huya-manual <https://...flv> | huya-manual --clear');
      }
      const data = await api('POST', '/api/host/huya-manual', { url });
      return output(data, data.huyaManualUrl ? `已设置虎牙手动备用源: ${data.huyaManualUrl}` : '已清除虎牙手动备用源');
    }

    if (cmd === 'bili-auth') {
      const sub = positionals[1] || 'status';
      if (sub === 'status') {
        const state = await api('GET', '/api/host/state');
        const info = state.biliAuth || { configured: false, uname: '', updatedAt: null };
        return output(info, info.configured ? `B 站凭据已配置 (${info.uname || '未知账号'})` : 'B 站凭据未配置');
      }
      if (sub === 'set') {
        let sessdata = '';
        if (values.stdin) {
          sessdata = await readStdinFirstLine(stdin);
        } else if (positionals[2] !== undefined) {
          writeErr('提示：命令行参数中的 SESSDATA 可能留在 shell 历史记录中，建议改用 --stdin。');
          sessdata = positionals[2];
        } else {
          throw new CliError(EXIT.USAGE, 'missing_sessdata', '用法: bili-auth set [<SESSDATA>|--stdin] [--skip-verify]');
        }
        const data = await api('POST', '/api/host/bili-auth', {
          sessdata,
          ...(values['skip-verify'] ? { skipVerify: true } : {}),
        });
        return output(data, `已保存 B 站凭据 (${data.biliAuth?.uname || '未校验账号'})`);
      }
      if (sub === 'clear') {
        await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '清除已保存的 B 站凭据' });
        const data = await api('POST', '/api/host/bili-auth', { clear: true });
        return output(data, '已清除 B 站凭据');
      }
      throw new CliError(EXIT.USAGE, 'unknown_subcommand', `未知 bili-auth 子命令: ${sub}`);
    }

    if (cmd === 'hide-ip') {
      const flag = positionals[1];
      if (flag !== 'on' && flag !== 'off') {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: hide-ip <on|off>');
      }
      const data = await api('POST', '/api/host/login-options', { hideIpOption: flag === 'on' });
      return output(data, `登录窗隐藏 IP 选项已${data.hideIpOption ? '开启' : '关闭'}`);
    }

    if (cmd === 'screen-share') {
      if (positionals[1] !== 'stop') {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: screen-share stop');
      }
      const data = await api('POST', '/api/host/screen-share/stop', {});
      return output(data, '已停止屏幕共享');
    }

    if (cmd === 'lock') {
      await confirmDestructive({ yes: values.yes, json, stdin, stderr, promptText: '吊销后台 Cookie 会话并断开宿主共享 WS' });
      const data = await api('POST', '/api/host/lock', {});
      return output(data, `已锁定后台 Cookie 会话${data.note ? `（${data.note}）` : ''}`);
    }

    if (cmd === 'api') {
      const method = (positionals[1] || '').toUpperCase();
      const apiPath = positionals[2] || '';
      if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method) || !apiPath.startsWith('/api/')) {
        throw new CliError(EXIT.USAGE, 'invalid_usage', '用法: api <METHOD> </api/...> [--data <json>]');
      }
      let reqBody;
      if (values.data !== undefined) {
        try {
          reqBody = JSON.parse(values.data);
        } catch (err) {
          throw new CliError(EXIT.USAGE, 'invalid_json', `--data 不是合法 JSON: ${err.message}`);
        }
      }
      const data = await api(method, apiPath, reqBody);
      return output(data, JSON.stringify(data, null, 2));
    }

    throw new CliError(EXIT.USAGE, 'unknown_command', `未知命令: ${cmd}（运行 help 查看全部命令）`);
  } catch (err) {
    if (err instanceof CliError) {
      if (json) {
        writeErr(JSON.stringify({
          ok: false,
          error: err.error,
          message: err.message,
          ...(err.status !== undefined ? { status: err.status } : {}),
        }));
      } else {
        writeErr(`错误 [${err.error}]: ${err.message}`);
      }
      return err.code;
    }
    const msg = err?.message || String(err);
    if (json) {
      writeErr(JSON.stringify({ ok: false, error: 'internal_error', message: msg }));
    } else {
      writeErr(`错误: ${msg}`);
    }
    return EXIT.ERROR;
  }
}

function isDirectInvocation() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href;
  }
}

if (isDirectInvocation()) {
  const code = await main();
  process.exitCode = code;
}
