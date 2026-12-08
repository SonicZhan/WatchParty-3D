import http from 'node:http';
import { once } from 'node:events';
import { randomInt, randomUUID, scrypt } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { validateCustomStream } from './room-admin.mjs';

const derive = promisify(scrypt);
const channels = new Set(['zh', 'zh-official', 'en', 'huya', 'bili1883358196', 'custom']);

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFKC').trim();
  return Array.from(text).length <= max && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : '';
}

async function readBody(req) {
  let len = 0;
  const parts = [];
  for await (const chunk of req) {
    len += chunk.length;
    if (len > 8192) throw Error('too_large');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

async function atomicWrite(target, data, mode = 0o600) {
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, { flag: 'wx', mode });
    await rename(temp, target);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
}

export async function runSetupServer({
  host = '127.0.0.1',
  port = 41732,
  dataDir,
  root,
  defaultPublicOrigin = null,
  defaultCapacity = 12,
}) {
  const setupHtml = await readFile(path.join(root, 'setup.html'), 'utf8');
  const suggestedRoomId = String(randomInt(10000000, 100000000));
  let completed = false;
  let resolveDone;
  const donePromise = new Promise(resolve => { resolveDone = resolve; });

  const reply = (res, status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname;
      if (req.method === 'GET' && route === '/api/health') {
        return reply(res, 200, { ok: true, mode: 'setup' });
      }
      if (req.method === 'GET' && route === '/api/setup/status') {
        return reply(res, 200, {
          ok: true,
          needsSetup: true,
          suggestedRoomId,
          defaultCapacity,
          port,
          publicUrl: defaultPublicOrigin || '',
        });
      }
      if (req.method === 'GET' && route === '/api/room') {
        return reply(res, 503, { error: 'setup_required', setupUrl: '/setup' });
      }
      if (req.method === 'POST' && route === '/api/setup/complete') {
        if (completed) return reply(res, 409, { error: 'already_configured', message: '已完成初始化，正在启动服务' });
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
          return reply(res, 415, { error: 'invalid_content_type' });
        }
        const data = await readBody(req);
        const roomId = typeof data?.roomId === 'string' ? data.roomId.trim() : '';
        if (!/^[0-9]{6,12}$/.test(roomId)) {
          return reply(res, 400, { error: 'invalid_room_id', message: '房间号必须为 6 至 12 位数字' });
        }
        const roomPassword = typeof data?.roomPassword === 'string' ? data.roomPassword : '';
        if (roomPassword.length < 8 || Buffer.byteLength(roomPassword) > 256) {
          return reply(res, 400, { error: 'invalid_room_password', message: '房间密码至少需要 8 个字符' });
        }
        const adminPassword = typeof data?.adminPassword === 'string' ? data.adminPassword : '';
        if (adminPassword.length < 6 || Buffer.byteLength(adminPassword) > 256) {
          return reply(res, 400, { error: 'invalid_admin_password', message: '管理员密码至少需要 6 个字符' });
        }
        const capNum = Number(data?.capacity);
        if (!Number.isInteger(capNum) || capNum < 1 || capNum > 50) {
          return reply(res, 400, { error: 'invalid_capacity', message: '人数上限必须为 1 至 50 的整数' });
        }
        const channel = channels.has(data?.channel) ? data.channel : 'huya';
        let customStream = null;
        if (channel === 'custom') {
          customStream = validateCustomStream(data?.customStream);
          if (!customStream) {
            return reply(res, 400, { error: 'invalid_custom_stream', message: '自定义直播源格式或地址无效' });
          }
        }
        const showName = cleanText(data?.showName, 80) || '好友私人观赛厅';
        let publicOrigin = defaultPublicOrigin || null;
        const rawPublicUrl = typeof data?.publicUrl === 'string' ? data.publicUrl.trim() : '';
        if (rawPublicUrl) {
          let parsedUrl;
          try { parsedUrl = new URL(rawPublicUrl); } catch {}
          if (!parsedUrl || parsedUrl.protocol !== 'https:') {
            return reply(res, 400, { error: 'invalid_public_url', message: '公网地址必须以 https:// 开头' });
          }
          publicOrigin = parsedUrl.origin;
        }

        await mkdir(dataDir, { recursive: true, mode: 0o700 });
        const salt = (await import('node:crypto')).randomBytes(16).toString('hex');
        const hash = (await derive(roomPassword, salt, 32)).toString('hex');
        const persistPublicOrigin = publicOrigin && !publicOrigin.endsWith('.trycloudflare.com') ? publicOrigin : null;
        const roomPayload = {
          version: 1,
          id: roomId,
          salt,
          hash,
          capacity: capNum,
          ...(persistPublicOrigin ? { publicOrigin: persistPublicOrigin } : {}),
        };
        await atomicWrite(path.join(dataDir, 'room.json'), JSON.stringify(roomPayload), 0o600);
        await atomicWrite(path.join(dataDir, 'admin-password'), adminPassword + '\n', 0o600);
        const channelPayload = customStream ? { channel, customStream } : { channel };
        await atomicWrite(path.join(dataDir, 'channel.json'), JSON.stringify(channelPayload), 0o600);
        await atomicWrite(path.join(dataDir, 'show.json'), JSON.stringify({ showName, showNumber: '001' }), 0o600);

        completed = true;
        reply(res, 200, {
          ok: true,
          roomId,
          roomPath: '/r/' + roomId + '/',
          publicUrl: publicOrigin || '',
        });
        setImmediate(() => {
          server.close(() => resolveDone(roomPayload));
          server.closeAllConnections();
        });
        return;
      }
      if (req.method === 'GET' && (route === '/' || route === '/setup' || /^\/r\/[0-9]{6,12}\/?$/.test(route))) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(setupHtml);
      }
      return reply(res, 404, { error: 'not_found' });
    } catch (err) {
      if (!res.headersSent) {
        reply(res, err.message === 'too_large' ? 413 : 400, { error: 'bad_request', message: err.message });
      }
    }
  });

  server.listen(port, host, () => {
    console.log(`WatchParty-3D setup wizard listening on http://${host}:${port}/setup`);
  });
  await Promise.race([
    once(server, 'listening'),
    once(server, 'error').then(([e]) => { throw e; }),
  ]);

  return await donePromise;
}
