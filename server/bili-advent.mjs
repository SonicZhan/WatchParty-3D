import {mkdir, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {BilibiliApiClient,LiveWS} from './bili-vendor.mjs';

const room=1883358196;
const api='https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo';
const navApi='https://api.bilibili.com/x/web-interface/nav';
const headers={'User-Agent':'Mozilla/5.0','Referer':`https://live.bilibili.com/${room}`};

export function extractSessdata(raw) {
  if (typeof raw !== 'string') return '';
  let val = raw.trim();
  if (!val) return '';
  const m = val.match(/(?:^|[;\s])SESSDATA=([^;\s]+)/i);
  if (m) val = m[1];
  val = decodeValueSafe(val);
  if (!val || val.length > 512 || /[\s;\p{Cc}\p{Cf}]/u.test(val)) return '';
  return val;
}

function decodeValueSafe(val) {
  return val.trim();
}

export async function getBiliSessionStatus(dataDir) {
  try {
    const raw = await readFile(path.join(dataDir, 'bili-auth', 'session.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const s = extractSessdata(parsed?.SESSDATA);
    if (!s) return { configured: false, uname: '', updatedAt: null };
    return {
      configured: true,
      uname: typeof parsed?.uname === 'string' ? parsed.uname : '',
      updatedAt: Number(parsed?.updatedAt) || null,
    };
  } catch {
    return { configured: false, uname: '', updatedAt: null };
  }
}

export async function verifyBiliSession(sessdata, fetcher = fetch) {
  const clean = extractSessdata(sessdata);
  if (!clean) return { ok: false, reason: 'SESSDATA 格式无效或为空' };
  try {
    const response = await fetcher(navApi, {
      headers: { 'User-Agent': 'Mozilla/5.0', Cookie: 'SESSDATA=' + clean },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, reason: `B站接口响应异常 (HTTP ${response.status})` };
    const body = await response.json();
    if (body?.code === 0 && body?.data?.isLogin === true) {
      return {
        ok: true,
        uname: typeof body.data.uname === 'string' ? body.data.uname : '',
        mid: Number(body.data.mid) || 0,
      };
    }
    return { ok: false, reason: body?.message || 'B站 SESSDATA 无效或已过期' };
  } catch {
    return { ok: false, reason: '校验 B站登录态时网络请求失败，请检查网络连接' };
  }
}

export async function saveBiliSession(dataDir, sessdata, meta = {}) {
  const clean = extractSessdata(sessdata);
  if (!clean) throw Error('invalid_bili_session');
  const dir = path.join(dataDir, 'bili-auth');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, 'session.json');
  const temp = `${target}.${randomUUID()}.tmp`;
  const payload = JSON.stringify({
    SESSDATA: clean,
    uname: typeof meta?.uname === 'string' ? meta.uname.slice(0, 48) : '',
    updatedAt: Date.now(),
  });
  try {
    await writeFile(temp, payload, { flag: 'wx', mode: 0o600 });
    await rename(temp, target);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
  return getBiliSessionStatus(dataDir);
}

export async function clearBiliSession(dataDir) {
  await unlink(path.join(dataDir, 'bili-auth', 'session.json')).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  return { configured: false, uname: '', updatedAt: null };
}

export async function resolveBiliStream({roomId,dataDir,fetcher=fetch,minQn=400}={}) {
  const cleanRoom = String(roomId || '').trim();
  if (!/^[0-9]{1,12}$/.test(cleanRoom)) return { state: 'unavailable' };
  try {
    const session = JSON.parse(await readFile(path.join(dataDir, 'bili-auth', 'session.json'), 'utf8')).SESSDATA;
    if (typeof session !== 'string' || !session || /[\r\n;]/.test(session)) return { state: 'unavailable' };
    const url = new URL(api);
    url.search = new URLSearchParams({ room_id: cleanRoom, protocol: '1', format: '2', codec: '0', qn: '10000', platform: 'web', ptype: '8' });
    const response = await fetcher(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: `https://live.bilibili.com/${cleanRoom}`, Cookie: 'SESSDATA=' + session },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { state: 'unavailable' };
    const body = await response.json();
    if (body.code !== 0 || body.data?.live_status !== 1) return { state: 'unavailable' };
    const candidates = [];
    for (const stream of body.data?.playurl_info?.playurl?.stream || []) {
      for (const format of stream.format || []) {
        for (const codec of format.codec || []) {
          if (stream.protocol_name !== 'http_hls' || format.format_name !== 'fmp4' || codec.codec_name !== 'avc' || !(codec.current_qn >= minQn)) continue;
          for (const line of codec.url_info || []) {
            const media = new URL(String(line.host) + String(codec.base_url) + String(line.extra));
            if (media.protocol !== 'https:' || !media.hostname.endsWith('.bilivideo.com') || media.username || media.password || !media.pathname.endsWith('.m3u8')) continue;
            candidates.push({ url: media.href, qn: codec.current_qn });
          }
        }
      }
    }
    candidates.sort((a, b) => b.qn - a.qn);
    if (candidates.length) return { state: 'live', url: candidates[0].url, qn: candidates[0].qn };
  } catch { /* Never disclose credentials, URLs, or upstream errors. */ }
  return { state: 'unavailable' };
}

export async function resolveBiliAdvent({dataDir,fetcher=fetch}={}) {
  const res = await resolveBiliStream({ roomId: room, dataDir, fetcher, minQn: 10000 });
  return res.state === 'live' ? { state: 'live', url: res.url } : { state: 'unavailable' };
}

export function createBiliDanmu({makeClient=()=>new BilibiliApiClient({fetch:(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)})}),makeSocket=(room,options)=>new LiveWS(room,options)}={}) {
  const clients=new Set();let socket,retry,idle,connecting=false,generation=0;
  function stop(){generation++;clearTimeout(retry);socket?.close();socket=null;connecting=false;}
  async function connect(){
    if(socket||connecting||!clients.size)return;
    connecting=true;const current=++generation;
    try {
      const client=makeClient();const fingerprint=await client.xapiSpi();
      client.cookies.set('buvid3',fingerprint.data.b_3);
      const info=(await client.xliveGetDanmuInfo({id:room})).data;
      if(current!==generation||!clients.size)return;
      const live=socket=makeSocket(room,{key:info.token,buvid:fingerprint.data.b_3});
      live.addEventListener('DANMU_MSG',({data})=>{
        const content=typeof data?.info?.[1]==='string'?data.info[1].replace(/[\p{Cc}\p{Cf}]/gu,' ').trim():'';
        if(!content||[...content].length>150)return;
        const chunk=`data: ${JSON.stringify({content})}\n\n`;
        for(const res of clients)if(!res.destroyed&&res.writableLength<65536)res.write(chunk);
      });
      live.addEventListener('error',()=>{});
      live.addEventListener('close',()=>{if(socket!==live)return;socket=null;if(clients.size)retry=setTimeout(connect,5000);});
    } catch {if(current===generation&&clients.size)retry=setTimeout(connect,10000);}
    finally{if(current===generation)connecting=false;}
  }
  function route(req,res){
    if(clients.size>=48){res.writeHead(503);return res.end();}
    clearTimeout(idle);res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
    res.write(': connected\n\n');clients.add(res);void connect();
    const ping=setInterval(()=>{if(!res.destroyed)res.write(': ping\n\n');},15000);
    req.on('close',()=>{clearInterval(ping);clients.delete(res);if(!clients.size)idle=setTimeout(stop,15000);});
  }
  return {route,close(){clearTimeout(idle);stop();for(const res of clients)res.end();clients.clear();}};
}
