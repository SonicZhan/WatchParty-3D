import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validateCustomStream } from './room-admin.mjs';
import { extractSessdata, verifyBiliSession } from './bili-advent.mjs';

const MAX_SAVED_STREAMS = 100;
const HOST_COOKIE_TTL_SEC = 12 * 3600;

async function optionalFile(filename) {
  try {
    return await readFile(filename, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function atomicWrite(target, content, mode = 0o600) {
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { flag: 'wx', mode });
    await rename(temp, target);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFKC').trim();
  return Array.from(text).length <= max && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : '';
}

export async function createHostConsole({
  dataDir,
  roomId,
  host,
  port,
  startedAt = Date.now(),
  admin,
  originOK,
  body,
  reply,
  listMembers,
  kickMember,
  kickAllMembers,
  muteMember,
  muteAll,
  getAnnouncement,
  setAnnouncement,
  getCapacity,
  setCapacity,
  getPublicOrigin,
  getPersistedPublicOrigin,
  setPublicOrigin,
  updateRoomPassword,
  getShow,
  updateShow,
  getChatCount,
  clearChatHistory,
  getIceServers,
  getLanUrls,
  getHideIpOption = () => false,
  setHideIpOption,
  getBiliAuthStatus = async () => ({ configured: false, uname: '', updatedAt: null }),
  saveBiliAuth,
  clearBiliAuth,
  screenShare = null,
  hostToken = null,
  getClientIp = req => String(req.socket?.remoteAddress || 'unknown'),
  isSecureRequest = (req, originStr) => Boolean(originStr && (req.headers.origin === originStr || req.headers.host === new URL(originStr).host)),
}) {
  const streamsFile = path.join(dataDir, 'streams.json');
  const huyaManualFile = path.join(dataDir, 'huya-live-url');
  const hostTokenFile = path.join(dataDir, 'host-token');
  const cookieName = 'cinema_host_admin_' + (roomId || 'room');
  const activeHostToken = (typeof hostToken === 'string' && hostToken.trim())
    ? hostToken.trim()
    : (process.env.ROOM_HOST_TOKEN?.trim() || randomBytes(24).toString('base64url'));
  const expectedHostTokenHash = createHash('sha256').update(activeHostToken).digest();
  await atomicWrite(hostTokenFile, activeHostToken + '\n', 0o600);

  const fallbackKey = randomBytes(32);
  let authEpoch = 1;
  const hostSockets = new Set();
  let streams = [];
  let streamWrites = Promise.resolve();
  let huyaManualWrites = Promise.resolve();
  const attempts = new Map();
  let totalAttempts = { count: 0, until: 0 };

  try {
    const raw = await optionalFile(streamsFile);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const valid = validateCustomStream(entry);
          if (!valid || typeof entry.id !== 'string' || !entry.id) continue;
          streams.push({
            id: entry.id.slice(0, 64),
            type: valid.type,
            url: valid.url,
            label: valid.label,
            updatedAt: Number(entry.updatedAt) || Date.now(),
          });
          if (streams.length >= MAX_SAVED_STREAMS) break;
        }
      }
    }
  } catch {
    streams = [];
  }

  function hostSigningKey() {
    const base = admin.getPersistKey?.() || fallbackKey;
    return createHmac('sha256', base).update('cinema/host-console/v2/' + roomId).digest();
  }

  function formatCookie(req, value, maxAgeSec) {
    const secure = isSecureRequest(req, getPublicOrigin());
    return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
  }

  function issueCookie(req, now = Date.now()) {
    const key = hostSigningKey();
    const expiresAt = now + HOST_COOKIE_TTL_SEC * 1000;
    const payload = Buffer.from(JSON.stringify([roomId, expiresAt, authEpoch, randomUUID()])).toString('base64url');
    const sig = createHmac('sha256', key).update(payload).digest().toString('base64url');
    return formatCookie(req, `${payload}.${sig}`, HOST_COOKIE_TTL_SEC);
  }

  function verifyAuth(req) {
    const key = hostSigningKey();
    const prefix = `${cookieName}=`;
    const token = String(req.headers.cookie || '')
      .split(';')
      .map(s => s.trim())
      .find(s => s.startsWith(prefix))
      ?.slice(prefix.length);
    if (!token || token.length > 700) return { ok: false };
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]{43}$/.test(parts[1])) return { ok: false };
    const mac = Buffer.from(parts[1], 'base64url');
    const expectedMac = createHmac('sha256', key).update(parts[0]).digest();
    if (mac.length !== expectedMac.length || !timingSafeEqual(mac, expectedMac)) return { ok: false };
    try {
      const [tokenRoom, expiresAt, epoch] = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      if (tokenRoom !== roomId || !Number.isFinite(expiresAt) || expiresAt <= Date.now() || epoch !== authEpoch) {
        return { ok: false };
      }
      return { ok: true, expiresAt, epoch };
    } catch {
      return { ok: false };
    }
  }

  function isAuthorized(req) {
    return verifyAuth(req).ok;
  }

  function verifyHostToken(candidate) {
    if (typeof candidate !== 'string' || !candidate) return false;
    const digest = createHash('sha256').update(candidate.trim()).digest();
    return digest.length === expectedHostTokenHash.length && timingSafeEqual(digest, expectedHostTokenHash);
  }

  function exchangeTokenCookie(req, token) {
    if (!verifyHostToken(token)) return '';
    return issueCookie(req);
  }

  function registerHostSocket(ws) {
    hostSockets.add(ws);
  }

  function unregisterHostSocket(ws) {
    hostSockets.delete(ws);
  }

  function isEpochValid(epoch) {
    return epoch === authEpoch;
  }

  function revokeHostAuth() {
    authEpoch++;
    for (const ws of [...hostSockets]) {
      try { ws.close(4003, 'Host auth revoked'); } catch {}
    }
  }

  async function mutateStreams(mutator) {
    const job = streamWrites.then(async () => {
      const { next, result } = mutator(streams);
      if (next) {
        await atomicWrite(streamsFile, JSON.stringify(next, null, 2), 0o600);
        streams = next;
      }
      return result;
    });
    streamWrites = job.catch(() => {});
    return await job;
  }

  async function writeHuyaManual(trimmed) {
    const job = huyaManualWrites.then(async () => {
      if (!trimmed) {
        await unlink(huyaManualFile).catch(err => {
          if (err.code !== 'ENOENT') throw err;
        });
        return '';
      }
      await atomicWrite(huyaManualFile, trimmed + '\n', 0o600);
      return trimmed;
    });
    huyaManualWrites = job.catch(() => {});
    return await job;
  }

  async function buildState(req, forceAuthorized = false) {
    if (!forceAuthorized && !isAuthorized(req)) {
      return {
        ok: true,
        authorized: false,
        isLocalhost: false,
        adminConfigured: admin.managed,
        roomId,
      };
    }
    const [manual, biliAuth, show] = await Promise.all([
      optionalFile(huyaManualFile), getBiliAuthStatus(), getShow(),
    ]);
    const members = listMembers();
    const publicOrigin = getPublicOrigin();
    const roomPath = `/r/${roomId}/`;
    const huyaManualUrl = (manual || '').trim();
    return {
      ok: true,
      authorized: true,
      isLocalhost: false,
      adminConfigured: admin.managed,
      room: {
        id: roomId,
        capacity: getCapacity(),
        count: members.length,
        roomPath,
        publicOrigin: publicOrigin || '',
        publicUrl: publicOrigin ? publicOrigin + roomPath : '',
        persistedPublicOrigin: getPersistedPublicOrigin() || '',
        host,
        port,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        lanUrls: getLanUrls().map(ip => `http://${ip}:${port}${roomPath}`),
        hideIpOption: Boolean(getHideIpOption()),
      },
      biliAuth,
      channel: admin.channel,
      customStream: admin.customStream,
      streams,
      show,
      announcement: getAnnouncement(),
      members,
      chatCount: getChatCount(),
      iceServers: getIceServers(),
      huyaManualUrl,
      ...(screenShare ? { screenShare: screenShare.snapshot(req) } : {}),
    };
  }

  function bearerToken(req) {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string') return null;
    const match = auth.match(/^Bearer\s+(\S{1,512})$/i);
    return match ? match[1] : null;
  }

  function checkRate(ip, now) {
    if (!attempts.has(ip) && attempts.size >= 1024) {
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
      if (attempts.size >= 1024) return null;
    }
    let entry = attempts.get(ip);
    if (!entry || entry.until <= now) {
      entry = { count: 0, until: now + 60_000 };
      attempts.set(ip, entry);
    }
    if (totalAttempts.until <= now) totalAttempts = { count: 0, until: now + 60_000 };
    if (entry.count >= 6 || totalAttempts.count >= 60) return null;
    return entry;
  }

  async function route(req, res, routePath) {
    const bearer = bearerToken(req);
    let tokenAuth = false;
    if (req.headers.authorization !== undefined) {
      const ip = getClientIp(req);
      const now = Date.now();
      const entry = checkRate(ip, now);
      if (!entry) {
        return reply(res, 429, { error: 'rate_limited', message: '尝试过于频繁，请 1 分钟后再试' });
      }
      if (!bearer || !verifyHostToken(bearer)) {
        entry.count++;
        totalAttempts.count++;
        return reply(res, 401, {
          error: 'invalid_host_token',
          message: '后台令牌无效（host-token 每次服务重启会重新生成，除非设置了 ROOM_HOST_TOKEN）',
        });
      }
      attempts.delete(ip);
      tokenAuth = true;
    }

    if (routePath === '/api/host/state') {
      if (req.method !== 'GET') return reply(res, 405, { error: 'method_not_allowed' });
      return reply(res, 200, await buildState(req, tokenAuth));
    }
    if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' });
    // Bearer 令牌不会被浏览器跨站自动携带，且服务端不返回 CORS 头，因此放行无 Origin 的命令行与服务端请求。
    if (!tokenAuth && !originOK(req, true)) return reply(res, 403, { error: 'invalid_origin' });

    if (routePath === '/api/host/lock') {
      revokeHostAuth();
      if (!tokenAuth) res.setHeader('Set-Cookie', formatCookie(req, '', 0));
      return reply(res, 200, tokenAuth
        ? { ok: true, note: 'host-token 本身仍有效，重启服务或更换 ROOM_HOST_TOKEN 才能轮换' }
        : { ok: true });
    }
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      return reply(res, 415, { error: 'invalid_content_type' });
    }
    const data = await body(req);

    if (routePath === '/api/host/unlock') {
      const ip = getClientIp(req);
      const now = Date.now();
      const entry = checkRate(ip, now);
      if (!entry) {
        return reply(res, 429, { error: 'rate_limited', message: '尝试过于频繁，请 1 分钟后再试' });
      }
      const tokenOk = typeof data?.token === 'string' && verifyHostToken(data.token);
      if (!tokenOk && !admin.managed) {
        return reply(res, 503, { error: 'admin_unavailable', message: '未配置管理员密码，请使用服务端生成的 host-token 链接登录' });
      }
      const pwOk = !tokenOk && admin.verifyPassword(data?.password);
      if (!tokenOk && !pwOk) {
        entry.count++;
        totalAttempts.count++;
        return reply(res, 401, { error: 'invalid_admin_password', message: '管理员密码或后台令牌不正确' });
      }
      attempts.delete(ip);
      const c = issueCookie(req, now);
      if (c) res.setHeader('Set-Cookie', c);
      return reply(res, 200, await buildState(req, true));
    }

    if (!tokenAuth && !isAuthorized(req)) {
      return reply(res, 403, { error: 'host_auth_required', message: '需要管理员权限，请先解锁管理后台' });
    }

    if (routePath === '/api/host/channel') {
      let nextChannel = data?.channel;
      let nextCustom = data?.customStream;
      if (typeof data?.streamId === 'string' && data.streamId) {
        const preset = streams.find(s => s.id === data.streamId);
        if (!preset) return reply(res, 404, { error: 'stream_not_found', message: '未找到该直播源预设' });
        nextChannel = 'custom';
        nextCustom = { type: preset.type, url: preset.url, label: preset.label };
      }
      try {
        const result = await admin.setChannelDirect(nextChannel, nextCustom);
        return reply(res, 200, result);
      } catch (err) {
        const msg = err.message === 'invalid_channel' ? '无效的直播频道' :
          err.message === 'invalid_custom_stream' ? '自定义直播流格式或地址无效' : '保存频道失败';
        return reply(res, err.message === 'channel_save_failed' ? 503 : 400, { error: err.message, message: msg });
      }
    }

    if (routePath === '/api/host/streams') {
      const valid = validateCustomStream(data);
      if (!valid) {
        return reply(res, 400, { error: 'invalid_custom_stream', message: '直播地址或 B 站房间号格式无效（需 https:// 或 127.0.0.1）' });
      }
      const id = typeof data?.id === 'string' && data.id.trim() ? data.id.trim().slice(0, 64) : randomUUID();
      const outcome = await mutateStreams(cur => {
        const idx = cur.findIndex(s => s.id === id);
        const entry = { id, type: valid.type, url: valid.url, label: valid.label, updatedAt: Date.now() };
        const next = cur.slice();
        if (idx >= 0) {
          next[idx] = entry;
        } else {
          if (next.length >= MAX_SAVED_STREAMS) {
            return { next: null, result: { limitReached: true } };
          }
          next.unshift(entry);
        }
        return { next, result: { entry } };
      });
      if (outcome.limitReached) {
        return reply(res, 400, { error: 'stream_limit_reached', message: `最多保存 ${MAX_SAVED_STREAMS} 条自定义直播源` });
      }
      const entry = outcome.entry;
      let active = null;
      if (data?.activate === true) {
        active = await admin.setChannelDirect('custom', { type: entry.type, url: entry.url, label: entry.label });
      }
      return reply(res, 200, { ok: true, stream: entry, streams, ...(active ? { channel: active.channel, customStream: active.customStream } : {}) });
    }

    if (routePath === '/api/host/streams/delete') {
      const id = typeof data?.id === 'string' ? data.id.trim() : '';
      if (!id) return reply(res, 400, { error: 'invalid_stream_id' });
      const found = await mutateStreams(cur => {
        const next = cur.filter(s => s.id !== id);
        if (next.length === cur.length) return { next: null, result: false };
        return { next, result: true };
      });
      if (!found) return reply(res, 404, { error: 'stream_not_found' });
      return reply(res, 200, { ok: true, streams });
    }

    if (routePath === '/api/host/show') {
      const showName = cleanText(data?.showName, 80);
      const showNumber = cleanText(data?.showNumber ?? (await getShow()).showNumber, 24);
      if (!showName || !showNumber) {
        return reply(res, 400, { error: 'invalid_show', message: '场次名称（1–80 字）或场次编号（1–24 字）无效' });
      }
      const show = await updateShow({ showName, showNumber });
      return reply(res, 200, { ok: true, show });
    }

    if (routePath === '/api/host/capacity') {
      const n = Number(data?.capacity);
      if (!Number.isInteger(n) || n < 1 || n > 50) {
        return reply(res, 400, { error: 'invalid_capacity', message: '人数上限必须为 1 至 50 的整数' });
      }
      await setCapacity(n);
      return reply(res, 200, { ok: true, capacity: getCapacity() });
    }

    if (routePath === '/api/host/public-url') {
      const rawUrl = typeof data?.publicUrl === 'string' ? data.publicUrl.trim() : '';
      let nextOrigin = '';
      if (rawUrl) {
        let parsed;
        try { parsed = new URL(rawUrl); } catch {}
        if (!parsed || parsed.protocol !== 'https:') {
          return reply(res, 400, { error: 'invalid_public_url', message: '公网访问地址必须为合法的 https:// URL' });
        }
        nextOrigin = parsed.origin;
      }
      await setPublicOrigin(nextOrigin || null);
      const updatedOrigin = getPublicOrigin();
      return reply(res, 200, {
        ok: true,
        publicOrigin: updatedOrigin || '',
        publicUrl: updatedOrigin ? `${updatedOrigin}/r/${roomId}/` : '',
        persistedPublicOrigin: getPersistedPublicOrigin() || '',
      });
    }

    if (routePath === '/api/host/announcement') {
      if (typeof data?.text !== 'string') return reply(res, 400, { error: 'invalid_announcement' });
      const normalized = data.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
      if (Array.from(normalized).length > 120) {
        return reply(res, 400, { error: 'announcement_too_long', message: '全房公告最多 120 字' });
      }
      const announcement = setAnnouncement(normalized, '房主后台');
      return reply(res, 200, { ok: true, announcement });
    }

    if (routePath === '/api/host/password') {
      if (typeof data?.password !== 'string' || data.password.length < 8 || Buffer.byteLength(data.password) > 256) {
        return reply(res, 400, { error: 'invalid_password', message: '房间入场密码需 8–256 字节' });
      }
      await updateRoomPassword(data.password);
      return reply(res, 200, { ok: true });
    }

    if (routePath === '/api/host/admin-password') {
      if (typeof data?.password !== 'string' || data.password.length < 6 || Buffer.byteLength(data.password) > 256) {
        return reply(res, 400, { error: 'invalid_admin_password', message: '管理员密码需 6–256 字节' });
      }
      await admin.updateAdminPassword(data.password);
      revokeHostAuth();
      if (!tokenAuth) {
        const refreshed = issueCookie(req);
        if (refreshed) res.setHeader('Set-Cookie', refreshed);
      }
      return reply(res, 200, { ok: true });
    }

    if (routePath === '/api/host/member') {
      const action = data?.action;
      if (action === 'mute-all' || action === 'unmute-all') {
        muteAll(action === 'mute-all', null);
        return reply(res, 200, { ok: true, members: listMembers() });
      }
      if (action === 'kick-all') {
        const kicked = kickAllMembers();
        return reply(res, 200, { ok: true, kicked, members: listMembers() });
      }
      if (typeof data?.memberId !== 'string' || !data.memberId) {
        return reply(res, 400, { error: 'invalid_member' });
      }
      if (action === 'kick') {
        const resKick = kickMember(data.memberId, null);
        if (!resKick?.ok) return reply(res, resKick?.status || 400, { error: resKick?.error || 'kick_failed' });
        return reply(res, 200, { ok: true, members: listMembers() });
      }
      if (action === 'mute' || action === 'unmute') {
        const resMute = muteMember(data.memberId, action === 'mute', null);
        if (!resMute?.ok) return reply(res, resMute?.status || 400, { error: resMute?.error || 'mute_failed' });
        return reply(res, 200, { ok: true, members: listMembers() });
      }
      return reply(res, 400, { error: 'invalid_action' });
    }

    if (routePath === '/api/host/chat/clear') {
      clearChatHistory();
      return reply(res, 200, { ok: true, chatCount: getChatCount() });
    }

    if (routePath === '/api/host/huya-manual') {
      if (typeof data?.url !== 'string') return reply(res, 400, { error: 'invalid_url' });
      const trimmed = data.url.trim();
      if (!trimmed) {
        await writeHuyaManual('');
        return reply(res, 200, { ok: true, huyaManualUrl: '' });
      }
      if (trimmed.length > 4096 || /[\r\n\s\p{Cc}\p{Cf}]/u.test(trimmed)) {
        return reply(res, 400, { error: 'invalid_url', message: '虎牙 FLV 链接包含空白或控制字符' });
      }
      let parsed;
      try { parsed = new URL(trimmed); } catch {}
      if (!parsed || parsed.protocol !== 'https:' || parsed.hash) {
        return reply(res, 400, { error: 'invalid_url', message: '虎牙手动备用源必须为不带 # 的 https:// FLV 地址' });
      }
      await writeHuyaManual(trimmed);
      return reply(res, 200, { ok: true, huyaManualUrl: trimmed });
    }

    if (routePath === '/api/host/bili-auth') {
      if (data?.clear === true || (typeof data?.sessdata === 'string' && !data.sessdata.trim())) {
        const biliAuth = clearBiliAuth ? await clearBiliAuth() : { configured: false, uname: '', updatedAt: null };
        return reply(res, 200, { ok: true, biliAuth });
      }
      const sessdata = extractSessdata(data?.sessdata);
      if (!sessdata) {
        return reply(res, 400, { error: 'invalid_bili_session', message: 'SESSDATA 格式无效，请粘贴 B 站 Cookie 中的 SESSDATA 值' });
      }
      let uname = '';
      if (data?.skipVerify !== true) {
        const check = await verifyBiliSession(sessdata);
        if (!check.ok) {
          return reply(res, 400, { error: 'invalid_bili_session', message: check.reason || 'B 站登录态校验失败或已过期' });
        }
        uname = check.uname || '';
      }
      const biliAuth = saveBiliAuth ? await saveBiliAuth(sessdata, { uname }) : { configured: true, uname, updatedAt: Date.now() };
      return reply(res, 200, { ok: true, biliAuth });
    }

    if (routePath === '/api/host/login-options') {
      if (typeof data?.hideIpOption !== 'boolean') {
        return reply(res, 400, { error: 'invalid_login_options' });
      }
      if (setHideIpOption) await setHideIpOption(data.hideIpOption);
      return reply(res, 200, { ok: true, hideIpOption: Boolean(getHideIpOption()) });
    }

    if (routePath === '/api/host/screen-share/config' && screenShare) {
      try {
        await screenShare.updateConfig(data);
        return reply(res, 200, { ok: true, screenShare: screenShare.snapshot(req) });
      } catch (err) {
        return reply(res, err.status || 400, {
          error: err.message || 'invalid_screen_share_config',
          message: err.message && err.message.startsWith('invalid_') ? '屏幕共享参数无效，请检查带宽、码率与密码' : err.message,
        });
      }
    }

    if (routePath === '/api/host/screen-share/stop' && screenShare) {
      screenShare.stopShare('stopped_by_host');
      return reply(res, 200, { ok: true, screenShare: screenShare.snapshot(req) });
    }

    return reply(res, 404, { error: 'not_found' });
  }

  return {
    route,
    isAuthorized,
    verifyAuth,
    isEpochValid,
    registerHostSocket,
    unregisterHostSocket,
    exchangeTokenCookie,
    hostTokenPath: hostTokenFile,
  };
}
