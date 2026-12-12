import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const TRANSPORTS = new Set(['p2p', 'relay']);

export const SCREEN_SHARE_LIMITS = Object.freeze({
  minBandwidthMbps: 7.5,
  maxBandwidthMbps: 100,
  defaultBandwidthMbps: 15,
  minBitrateMbps: 1.5,
  maxBitrateMbps: 10,
  defaultBitrateMbps: 2.5,
});

function roundHalfMbps(value) {
  return Math.round(value * 2) / 2;
}

export function validateMbpsLimit(raw, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return Math.min(max, Math.max(min, roundHalfMbps(num)));
}

export function clampScreenShareConfig(input = {}) {
  const bw = validateMbpsLimit(
    input.maxBandwidthMbps,
    SCREEN_SHARE_LIMITS.minBandwidthMbps,
    SCREEN_SHARE_LIMITS.maxBandwidthMbps
  ) ?? SCREEN_SHARE_LIMITS.defaultBandwidthMbps;
  const br = validateMbpsLimit(
    input.maxBitrateMbps,
    SCREEN_SHARE_LIMITS.minBitrateMbps,
    SCREEN_SHARE_LIMITS.maxBitrateMbps
  ) ?? SCREEN_SHARE_LIMITS.defaultBitrateMbps;
  const transport = TRANSPORTS.has(input.transport) ? input.transport : 'p2p';
  return {
    allowClientShare: Boolean(input.allowClientShare),
    maxBandwidthMbps: bw,
    maxBitrateMbps: br,
    transport,
  };
}

export function detectCloudflareRequest(req, publicOrigin = '') {
  const headers = req?.headers || {};
  if (headers['cf-ray'] || headers['cf-connecting-ip'] || headers['cf-visitor']) return true;
  const host = String(headers.host || '').toLowerCase();
  const origin = String(publicOrigin || '').toLowerCase();
  return host.endsWith('.trycloudflare.com') || origin.includes('.trycloudflare.com');
}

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

function validSignalPayload(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.description) {
    const { type, sdp } = m.description;
    if ((type === 'offer' || type === 'answer') && typeof sdp === 'string' && sdp.length <= 48_000) {
      return { description: { type, sdp } };
    }
    return null;
  }
  if (m.candidate === null) return { candidate: null };
  if (m.candidate && typeof m.candidate.candidate === 'string' && m.candidate.candidate.length <= 2048) {
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = m.candidate;
    if (
      (sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 256)) ||
      (sdpMLineIndex != null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 128)) ||
      (usernameFragment != null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256))
    ) {
      return null;
    }
    return { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } };
  }
  return null;
}

export async function createScreenShareController({
  dataDir,
  members,
  session,
  originOK,
  body,
  reply,
  broadcast,
  sendToMember,
  getPublicOrigin = () => '',
  getIceServersFor = () => [],
  stopWatchRelay = () => {},
  getClientIp = req => String(req.socket?.remoteAddress || 'unknown'),
}) {
  const configFile = path.join(dataDir, 'screen-share.json');
  let config = {
    allowClientShare: false,
    passwordSalt: '',
    passwordHash: '',
    maxBandwidthMbps: SCREEN_SHARE_LIMITS.defaultBandwidthMbps,
    maxBitrateMbps: SCREEN_SHARE_LIMITS.defaultBitrateMbps,
    transport: 'p2p',
  };

  try {
    const raw = await optionalFile(configFile);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      const clamped = clampScreenShareConfig(parsed);
      config = {
        ...clamped,
        passwordSalt: typeof parsed.passwordSalt === 'string' && /^[a-f0-9]{16,64}$/i.test(parsed.passwordSalt)
          ? parsed.passwordSalt : '',
        passwordHash: typeof parsed.passwordHash === 'string' && /^[a-f0-9]{64}$/i.test(parsed.passwordHash)
          ? parsed.passwordHash : '',
      };
    }
  } catch {
    // Keep clean defaults when file does not exist or is unreadable
  }

  let active = null;
  let writes = Promise.resolve();
  const attempts = new Map();
  let totalAttempts = { count: 0, until: 0 };
  let pendingVerifies = 0;
  const MAX_PENDING_VERIFIES = 4;

  async function saveConfig() {
    const job = writes.then(() => atomicWrite(configFile, JSON.stringify(config, null, 2), 0o600));
    writes = job.catch(() => {});
    await job;
  }

  function sendHost(ws, event) {
    if (!ws || ws.readyState !== 1) return;
    if (ws.bufferedAmount > 512 * 1024) return;
    ws.send(JSON.stringify(event));
  }

  function publicConfig() {
    return {
      allowClientShare: config.allowClientShare,
      passwordConfigured: Boolean(config.passwordHash),
      maxBandwidthMbps: config.maxBandwidthMbps,
      maxBitrateMbps: config.maxBitrateMbps,
      transport: config.transport,
    };
  }

  function publicState() {
    const base = publicConfig();
    if (!active) {
      return { active: false, ...base };
    }
    const viewerCount = [...members.keys()].filter(id => id !== active.sharerId).length;
    return {
      ...base,
      active: true,
      sessionId: active.sessionId,
      sharerId: active.sharerId,
      sharerName: active.sharerName,
      isHost: active.isHost,
      transport: active.transport,
      maxBandwidthMbps: active.maxBandwidthMbps,
      maxBitrateMbps: active.maxBitrateMbps,
      startedAt: active.startedAt,
      viewerCount,
    };
  }

  function snapshot(req) {
    return {
      ...publicState(),
      limits: SCREEN_SHARE_LIMITS,
      cloudflareDetected: detectCloudflareRequest(req, getPublicOrigin()),
    };
  }

  function hasValidGrant(s) {
    if (!config.allowClientShare || !config.passwordHash || !s?.screenShareGrant) return false;
    const g = s.screenShareGrant;
    return g.passwordHash === config.passwordHash && Number(g.until) > Date.now();
  }

  function effectiveLimits(reqBw, reqBr) {
    const bwPref = validateMbpsLimit(
      reqBw,
      SCREEN_SHARE_LIMITS.minBandwidthMbps,
      SCREEN_SHARE_LIMITS.maxBandwidthMbps
    ) ?? config.maxBandwidthMbps;
    const brPref = validateMbpsLimit(
      reqBr,
      SCREEN_SHARE_LIMITS.minBitrateMbps,
      SCREEN_SHARE_LIMITS.maxBitrateMbps
    ) ?? config.maxBitrateMbps;
    return {
      maxBandwidthMbps: Math.max(SCREEN_SHARE_LIMITS.minBandwidthMbps, Math.min(config.maxBandwidthMbps, bwPref)),
      maxBitrateMbps: Math.max(SCREEN_SHARE_LIMITS.minBitrateMbps, Math.min(config.maxBitrateMbps, brPref)),
    };
  }

  function stopShare(reason = 'stopped') {
    if (!active) return false;
    const prev = active;
    active = null;
    if (prev.transport === 'relay') {
      try { stopWatchRelay(); } catch {}
    }
    const stopNotice = { type: 'screen-share-stopped', sessionId: prev.sessionId, reason };
    if (prev.isHost) {
      sendHost(prev.hostWs, stopNotice);
    } else {
      const m = members.get(prev.sharerId);
      if (m) sendToMember(m, stopNotice);
    }
    broadcast({ type: 'screen-share-state', ...publicState() });
    return true;
  }

  async function updateConfig(input) {
    if (!input || typeof input !== 'object') {
      throw Object.assign(new Error('invalid_screen_share_config'), { status: 400 });
    }
    const next = { ...config };
    if (input.allowClientShare !== undefined) {
      if (typeof input.allowClientShare !== 'boolean') {
        throw Object.assign(new Error('invalid_screen_share_config'), { status: 400 });
      }
      next.allowClientShare = input.allowClientShare;
    }
    if (input.maxBandwidthMbps !== undefined) {
      const bw = validateMbpsLimit(
        input.maxBandwidthMbps,
        SCREEN_SHARE_LIMITS.minBandwidthMbps,
        SCREEN_SHARE_LIMITS.maxBandwidthMbps
      );
      if (bw === null) {
        throw Object.assign(new Error('invalid_bandwidth_limit'), {
          status: 400,
          message: `带宽上限需在 ${SCREEN_SHARE_LIMITS.minBandwidthMbps}–${SCREEN_SHARE_LIMITS.maxBandwidthMbps} Mbps 之间`,
        });
      }
      next.maxBandwidthMbps = bw;
    }
    if (input.maxBitrateMbps !== undefined) {
      const br = validateMbpsLimit(
        input.maxBitrateMbps,
        SCREEN_SHARE_LIMITS.minBitrateMbps,
        SCREEN_SHARE_LIMITS.maxBitrateMbps
      );
      if (br === null) {
        throw Object.assign(new Error('invalid_bitrate_limit'), {
          status: 400,
          message: `码率上限需在 ${SCREEN_SHARE_LIMITS.minBitrateMbps}–${SCREEN_SHARE_LIMITS.maxBitrateMbps} Mbps 之间`,
        });
      }
      next.maxBitrateMbps = br;
    }
    if (input.transport !== undefined) {
      if (!TRANSPORTS.has(input.transport)) {
        throw Object.assign(new Error('invalid_transport'), { status: 400 });
      }
      next.transport = input.transport;
    }
    if (input.clearPassword === true || input.password === '') {
      next.passwordSalt = '';
      next.passwordHash = '';
    } else if (typeof input.password === 'string' && input.password.length > 0) {
      if (input.password.length < 8 || Buffer.byteLength(input.password) > 256) {
        throw Object.assign(new Error('invalid_screen_share_password'), {
          status: 400,
          message: '客户端共享密码至少 8 位且不超过 256 字节',
        });
      }
      const salt = randomBytes(16).toString('hex');
      const derived = await derive(input.password, salt, 32);
      next.passwordSalt = salt;
      next.passwordHash = derived.toString('hex');
    }

    config = next;
    await saveConfig();
    if (active && !active.isHost && (!config.allowClientShare || !config.passwordHash)) {
      stopShare('disabled_by_host');
    } else if (active) {
      active.maxBandwidthMbps = Math.min(active.maxBandwidthMbps, config.maxBandwidthMbps);
      active.maxBitrateMbps = Math.min(active.maxBitrateMbps, config.maxBitrateMbps);
      broadcast({ type: 'screen-share-state', ...publicState() });
    }
    broadcast({ type: 'screen-share-config', config: publicConfig() });
    return publicConfig();
  }

  function startShare({ sharerId, sharerName, isHost, maxBandwidthMbps, maxBitrateMbps, hostWs = null }) {
    if (active) {
      if (!isHost) {
        return {
          ok: false,
          status: 409,
          error: 'share_busy',
          message: `${active.sharerName} 正在共享屏幕，请等待其结束后再试`,
        };
      }
      stopShare('taken_over_by_host');
    }
    const limits = effectiveLimits(maxBandwidthMbps, maxBitrateMbps);
    active = {
      sessionId: randomUUID(),
      sharerId,
      sharerName: String(sharerName || (isHost ? '房主' : '观众')),
      isHost: Boolean(isHost),
      transport: config.transport,
      maxBandwidthMbps: limits.maxBandwidthMbps,
      maxBitrateMbps: limits.maxBitrateMbps,
      startedAt: Date.now(),
      hostWs,
    };
    const viewerIds = [...members.keys()].filter(id => id !== sharerId);
    const state = publicState();
    broadcast({ type: 'screen-share-state', ...state });
    return {
      ok: true,
      state,
      viewerIds,
      iceServers: getIceServersFor(sharerId),
    };
  }

  function canStartRelay(req, peerId, sessionId) {
    if (!active || active.transport !== 'relay') return false;
    if (sessionId != null && sessionId !== active.sessionId) return false;
    if (active.isHost && peerId === 'host') return true;
    return !active.isHost && peerId === active.sharerId;
  }

  function handleMemberJoin(member) {
    if (!active || active.transport !== 'p2p' || member.id === active.sharerId) return;
    const notice = {
      type: 'screen-share-viewer-join',
      sessionId: active.sessionId,
      viewerId: member.id,
      viewerName: member.name,
    };
    if (active.isHost) {
      sendHost(active.hostWs, notice);
    } else {
      const sharer = members.get(active.sharerId);
      if (sharer) sendToMember(sharer, notice);
    }
  }

  function handleMemberLeave(memberId) {
    if (!active) return;
    if (!active.isHost && active.sharerId === memberId) {
      stopShare('sharer_disconnected');
      return;
    }
    if (active.transport === 'p2p' && memberId !== active.sharerId) {
      const notice = {
        type: 'screen-share-viewer-leave',
        sessionId: active.sessionId,
        viewerId: memberId,
      };
      if (active.isHost) {
        sendHost(active.hostWs, notice);
      } else {
        const sharer = members.get(active.sharerId);
        if (sharer) sendToMember(sharer, notice);
      }
    }
  }

  function routeSignal({ fromId, message }) {
    if (!active || active.transport !== 'p2p') return false;
    if (!message || message.sessionId !== active.sessionId) return false;
    const payload = validSignalPayload(message);
    if (!payload) return false;
    const to = message.to;
    if (fromId === active.sharerId) {
      if (payload.description && payload.description.type !== 'offer') return false;
      if (typeof to !== 'string' || to === active.sharerId) return false;
      const target = members.get(to);
      if (!target) return false;
      sendToMember(target, {
        type: 'screen-signal',
        sessionId: active.sessionId,
        from: fromId,
        ...payload,
      });
      return true;
    }
    if (payload.description && payload.description.type !== 'answer') return false;
    if (to !== active.sharerId || !members.has(fromId)) return false;
    const forward = {
      type: 'screen-signal',
      sessionId: active.sessionId,
      from: fromId,
      ...payload,
    };
    if (active.isHost) {
      sendHost(active.hostWs, forward);
    } else {
      const sharer = members.get(active.sharerId);
      if (!sharer) return false;
      sendToMember(sharer, forward);
    }
    return true;
  }

  function isActiveSharer(id, sessionId) {
    return Boolean(active && active.sharerId === id && (sessionId == null || active.sessionId === sessionId));
  }

  function relayIdle(now) {
    // Also releases a share when the browser was suspended before /watch/start.
    if (active?.transport === 'relay' && now - active.startedAt > 20000) stopShare('relay_timeout');
  }

  function detachHostSocket(ws) {
    if (active?.isHost && active.hostWs === ws) {
      stopShare('host_disconnected');
    }
  }

  async function verifyClientPassword(candidate, key) {
    if (!config.allowClientShare) {
      return { ok: false, status: 403, error: 'client_share_disabled', message: '房主尚未开启客户端屏幕共享权限' };
    }
    if (!config.passwordHash || !config.passwordSalt) {
      return { ok: false, status: 403, error: 'password_not_configured', message: '房主尚未设置客户端共享权限密码' };
    }
    const now = Date.now();
    if (!attempts.has(key) && attempts.size >= 1024) {
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
      if (attempts.size >= 1024) {
        return { ok: false, status: 429, error: 'rate_limited', message: '密码尝试过于频繁，请 1 分钟后再试' };
      }
    }
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      entry = { count: 0, until: now + 60_000 };
      attempts.set(key, entry);
    }
    if (totalAttempts.until <= now) totalAttempts = { count: 0, until: now + 60_000 };
    if (entry.count >= 6 || totalAttempts.count >= 60 || pendingVerifies >= MAX_PENDING_VERIFIES) {
      return { ok: false, status: 429, error: 'rate_limited', message: '密码尝试过于频繁，请 1 分钟后再试' };
    }
    entry.count++;
    totalAttempts.count++;
    if (typeof candidate !== 'string' || !candidate || Buffer.byteLength(candidate) > 256) {
      return { ok: false, status: 401, error: 'invalid_screen_share_password', message: '共享权限密码不正确' };
    }
    pendingVerifies++;
    let derived;
    try {
      derived = await derive(candidate, config.passwordSalt, 32);
    } finally {
      pendingVerifies--;
    }
    const expected = Buffer.from(config.passwordHash, 'hex');
    if (derived.length !== expected.length || !timingSafeEqual(derived, expected)) {
      return { ok: false, status: 401, error: 'invalid_screen_share_password', message: '共享权限密码不正确' };
    }
    totalAttempts.count = Math.max(0, totalAttempts.count - 1);
    attempts.delete(key);
    return {
      ok: true,
      grant: {
        passwordHash: config.passwordHash,
        until: now + 30 * 60_000,
      },
    };
  }

  function resolveMemberForGroup(group, peerId) {
    if (typeof peerId === 'string' && peerId) {
      const target = members.get(peerId);
      if (!target || target.user.group !== group) return { error: 'invalid_peer' };
      return { member: target };
    }
    const fallback = [...members.values()].find(m => m.user.group === group);
    return fallback ? { member: fallback } : { error: 'join_room_first' };
  }

  async function route(req, res, routePath) {
    const s = session(req);
    if (!s) return reply(res, 401, { error: 'login_required' });
    if (routePath === '/api/screen-share/status') {
      if (req.method !== 'GET') return reply(res, 405, { error: 'method_not_allowed' });
      return reply(res, 200, {
        ...snapshot(req),
        unlocked: hasValidGrant(s),
      });
    }
    if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' });
    if (!originOK(req, true)) return reply(res, 403, { error: 'invalid_origin' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      return reply(res, 415, { error: 'invalid_content_type' });
    }
    const data = await body(req);

    if (routePath === '/api/screen-share/unlock') {
      const rateKey = getClientIp(req);
      const result = await verifyClientPassword(data?.password, rateKey);
      if (!result.ok) {
        return reply(res, result.status, { error: result.error, message: result.message });
      }
      s.screenShareGrant = result.grant;
      return reply(res, 200, {
        ok: true,
        unlocked: true,
        ...publicState(),
      });
    }

    if (routePath === '/api/screen-share/start') {
      const resolved = resolveMemberForGroup(s.group, data?.peerId);
      if (resolved.error) {
        return reply(res, resolved.error === 'invalid_peer' ? 403 : 401, { error: resolved.error });
      }
      const member = resolved.member;
      if (!config.allowClientShare) {
        return reply(res, 403, { error: 'client_share_disabled', message: '房主未开启客户端屏幕共享' });
      }
      if (!hasValidGrant(s)) {
        return reply(res, 403, { error: 'screen_share_password_required', message: '请先输入正确的共享权限密码' });
      }
      const resStart = startShare({
        sharerId: member.id,
        sharerName: member.name,
        isHost: false,
        maxBandwidthMbps: data?.maxBandwidthMbps,
        maxBitrateMbps: data?.maxBitrateMbps,
      });
      if (!resStart.ok) {
        return reply(res, resStart.status, { error: resStart.error, message: resStart.message });
      }
      return reply(res, 200, {
        ok: true,
        state: resStart.state,
        viewerIds: resStart.viewerIds,
        iceServers: resStart.iceServers,
      });
    }

    if (routePath === '/api/screen-share/stop') {
      const resolved = resolveMemberForGroup(s.group, data?.peerId);
      const member = resolved.member;
      if (!active || active.isHost || !member || active.sharerId !== member.id) {
        return reply(res, 403, { error: 'not_active_sharer' });
      }
      if (data?.sessionId && data.sessionId !== active.sessionId) {
        return reply(res, 409, { error: 'wrong_session' });
      }
      stopShare('stopped_by_sharer');
      return reply(res, 200, { ok: true, ...publicState() });
    }

    return reply(res, 404, { error: 'not_found' });
  }

  return {
    route,
    updateConfig,
    startShare,
    stopShare,
    canStartRelay,
    relayIdle,
    handleMemberJoin,
    handleMemberLeave,
    routeSignal,
    isActiveSharer,
    detachHostSocket,
    publicConfig,
    publicState,
    snapshot,
    hasValidGrant,
  };
}
