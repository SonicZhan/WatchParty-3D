import {createHash, randomInt} from 'node:crypto';

const PROFILE = 'https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=10188';
const ROOM_PAGE = 'https://www.huya.com/10188';
const MOMENT = 'https://liveapi.huya.com/moment/getMomentContent';
const REQUEST_TIMEOUT = 2500;
const CACHE_MS = 12_000;
const FRESH_INTERVAL_MS = 2000;
const EXPIRY_MARGIN_MS = 8000;
const OWNER = '333393123';

function urlOf(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

function httpsPortal(value) {
  const url = urlOf(value);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null;
  url.protocol = 'https:';
  return url;
}

function numberOrNull(value) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
    Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}

function result(state, asOf, id = '', position = null, sources = []) {
  return {state, id, position, asOf, sources};
}

async function readJson(fetchPage, url) {
  const response = await fetchPage(url, {
    redirect:'error', headers:{accept:'application/json'}, signal:AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('Huya request failed'), {status:response.status});
  }
  return response.json();
}

// A signed source must have enough time left for a viewer to start playback.
// Undefined means that the supplied URL does not declare a Huya expiry.
function expiryOf(url, now) {
  const times = url.searchParams.getAll('wsTime');
  if (!times.length) return undefined;
  if (times.length !== 1 || !/^[\da-f]{1,12}$/i.test(times[0])) return null;
  const expiry = Number.parseInt(times[0],16) * 1000;
  return Number.isSafeInteger(expiry) && expiry > now + EXPIRY_MARGIN_MS ? expiry : null;
}

function restricted(item) {
  const flags=['isRoomPay','isPayRoom','isPay','isSecret','isWatchTogetherVip','roomLimit','isTrial','isTrialOnly','isPreviewOnly',
    'iIsTrial','iNeedLogin','iNeedVip','iIsVip','iIsPay','iLimitType','iPermission','needLogin','isVip','isPaid'];
  return flags.some(key => item?.[key] != null && ![0,'0',false,'false',''].includes(item[key]));
}

function replaySources(definitions, uid, now) {
  if (!Array.isArray(definitions)) return [];
  const sources = new Map();
  for (const definition of definitions) {
    const url = httpsPortal(definition?.m3u8 ?? definition?.url);
    if (!url || !url.hostname.endsWith('.cdn.huya.com') ||
        !url.pathname.startsWith(`/vhuya/danmu/liverecord/${uid}/`) || !url.pathname.endsWith('.m3u8')) continue;
    const expiresAt=expiryOf(url,now);
    if(restricted(definition) || expiresAt===null) continue;
    sources.set(url.href, {url:url.href, height:numberOrNull(definition.height) ?? 0,
      bitrate:numberOrNull(definition.definition) ?? 0, ...(expiresAt ? {expiresAt} : {})});
  }
  return [...sources.values()].sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
}

const PUBLIC_QUALITY = /^(?:原画|蓝光(?:\d+M)?|超清|高清|标清|流畅)$/i;
const LIVE_RATIO = /([?&]ratio=)(\d+)(?=&|$)/g;

function publicRates(rateArray) {
  if (!Array.isArray(rateArray)) return [];
  return [...new Set(rateArray.flatMap(rate => {
    const bitrate = numberOrNull(rate?.iBitRate);
    const available = rate?.iCodecType === 0 && rate.iCompatibleFlag === 0 &&
      PUBLIC_QUALITY.test(rate.sDisplayName) && !restricted(rate);
    return available && Number.isSafeInteger(bitrate) ? [bitrate] : [];
  }))].sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : b - a));
}

function sourceRatio(url, rateArray, rates) {
  const values = url.searchParams.getAll('ratio');
  if (values.length > 1 || (values.length && !/^\d+$/.test(values[0]))) return null;
  const bitrate = Number(values[0] ?? 0);
  if (!Number.isSafeInteger(bitrate)) return null;
  if (rates.length && !rates.includes(bitrate) &&
      (values.length || rateArray.some(rate => numberOrNull(rate?.iBitRate) === bitrate))) return null;
  return bitrate;
}

function liveSources(hls, now) {
  if (!Array.isArray(hls?.multiLine) || restricted(hls)) return [];
  const rates = publicRates(hls.rateArray);
  if (hls.rateArray?.length && !rates.length) return [];
  const lines = hls.multiLine.filter(line => !restricted(line)).map(line => httpsPortal(line?.url)).filter(url =>
    url?.hostname.endsWith('.hls.huya.com') && url.pathname.endsWith('.m3u8') && expiryOf(url,now)!==null);
  lines.sort((a, b) => Number(b.hostname === 'hs.hls.huya.com') - Number(a.hostname === 'hs.hls.huya.com'));
  const sources = new Map();
  for (const bitrate of rates) {
    for (const line of lines) {
      if (line.searchParams.getAll('ratio').length !== 1 || !/^\d+$/.test(line.searchParams.get('ratio'))) continue;
      const search = line.search.replace(LIVE_RATIO, (_, prefix) => `${prefix}${bitrate}`);
      if (search === line.search && line.searchParams.get('ratio') !== String(bitrate)) continue;
      const url = `${line.origin}${line.pathname}${search}${line.hash}`;
      const expiresAt=expiryOf(line,now);
      sources.set(url, {url, height:0, bitrate, ...(expiresAt ? {expiresAt} : {})});
    }
  }
  // Keep the public URL from each CDN as a fallback when its advertised variants fail.
  for (const line of lines) if (!sources.has(line.href)) {
    const bitrate = sourceRatio(line,hls.rateArray,rates);
    if (bitrate===null) continue;
    const expiresAt=expiryOf(line,now);
    sources.set(line.href, {url:line.href, height:0, bitrate, ...(expiresAt ? {expiresAt} : {})});
  }
  return [...sources.values()];
}

function liveFlvSources(profile, now) {
  const flv = profile.stream?.flv;
  if (String(profile.liveData?.uid) !== OWNER || !Array.isArray(flv?.multiLine) || restricted(flv)) return [];
  const rates=publicRates(flv.rateArray);
  if (flv.rateArray?.length && !rates.length) return [];
  const sources = new Map();
  for (const line of flv.multiLine) {
    const raw=line?.url;
    if (restricted(line) || typeof raw !== 'string' || raw.length > 4096 || /[\s\\]/.test(raw)) continue;
    const url = httpsPortal(raw);
    if (!url || url.hash || !/^[a-z0-9-]+\.flv\.huya\.com$/.test(url.hostname) ||
        !/^\/(?:src|huyalive)\/333393123-333393123-[a-zA-Z0-9-]+\.flv$/.test(url.pathname)) continue;
    const expiresAt=expiryOf(url,now), secrets=url.searchParams.getAll('wsSecret');
    if (expiresAt===null || secrets.length > 1 || (secrets.length && (!secrets[0] || !expiresAt))) continue;
    const bitrate=sourceRatio(url,flv.rateArray,rates);
    if (bitrate===null) continue;
    sources.set(url.href,{url:url.href,format:'flv',height:0,bitrate,
      ...(expiresAt ? {expiresAt} : {})});
  }
  return [...sources.values()];
}

// Sign only the public DANK1NG room's official FLV origins. The page supplies
// short-lived signing material; each playback request gets a new signature.
async function signedPageSources(fetchPage, now) {
  const response = await fetchPage(ROOM_PAGE, {redirect:'error',
    headers:{'user-agent':'Mozilla/5.0'}, signal:AbortSignal.timeout(REQUEST_TIMEOUT)});
  if (!response.ok) { await response.body?.cancel(); return []; }
  const html = await response.text();
  const roomMatch = html.match(/var\s+TT_ROOM_DATA\s*=\s*(\{[^\n]+?\})\s*;/);
  const streamMatch = html.match(/stream:\s*(\{.+?\})\s*}\s*;/s);
  if (!roomMatch || !streamMatch) return [];
  const room=JSON.parse(roomMatch[1]), stream=JSON.parse(streamMatch[1]), entry=stream.data?.[0];
  if (room.state!=='ON' || !room.isOn || restricted(room) || String(entry?.gameLiveInfo?.uid)!==OWNER ||
      restricted(entry?.gameLiveInfo) || !Array.isArray(entry?.gameStreamInfoList)) return [];
  return entry.gameStreamInfoList.flatMap(line => {
    if (restricted(line) || typeof line.sFlvAntiCode !== 'string' ||
        typeof line.sStreamName !== 'string' || line.sFlvUrlSuffix !== 'flv') return [];
    const base=httpsPortal(line.sFlvUrl);
    if (!base || !/^[a-z0-9-]+\.flv\.huya\.com$/.test(base.hostname) ||
        !['/src','/huyalive'].includes(base.pathname) || base.search || base.hash ||
        !/^333393123-333393123-[a-zA-Z0-9-]+$/.test(line.sStreamName)) return [];
    const params=new URLSearchParams(line.sFlvAntiCode.replaceAll('&amp;','&'));
    const wsTime=params.get('wsTime'), fm=params.get('fm'), ctype=params.get('ctype') || 'huya_live';
    if (!wsTime || !fm || !/^[\w-]+$/.test(ctype)) return [];
    const url=new URL(`${base.href}/${line.sStreamName}.flv`);
    url.searchParams.set('wsTime',wsTime);
    const expiresAt=expiryOf(url,now);
    const prefix=Buffer.from(fm,'base64').toString().split('_')[0];
    if (!expiresAt || !prefix || prefix.length>256) return [];
    return [{base:url.origin+url.pathname,wsTime,expiresAt,prefix,ctype,fs:params.get('fs') || ''}];
  });
}

function signSources(programme, now) {
  if (!programme.signedPage?.length) return programme;
  const {signedPage,...result}=programme;
  const sources=signedPage.filter(line=>line.expiresAt>now+EXPIRY_MARGIN_MS).map(line=>{
    const uid=randomInt(12340000,12350000), u=((uid<<8)|(uid>>>24))>>>0;
    const seqid=uid+now, streamName=line.base.split('/').at(-1).slice(0,-4);
    const md5=value=>createHash('md5').update(value).digest('hex');
    const wsSecret=md5(`${line.prefix}_${u}_${streamName}_${md5(`${seqid}|${line.ctype}|100`)}_${line.wsTime}`);
    const query=new URLSearchParams({wsSecret,wsTime:line.wsTime,ctype:line.ctype,fs:line.fs,
      seqid:String(seqid),u:String(u),sdk_sid:String(now),ratio:'0',t:'100',ver:'1',sv:'2401090219',codec:'264'});
    return {url:`${line.base}?${query}`,format:'flv',height:0,bitrate:0,expiresAt:line.expiresAt};
  });
  return {...result,sources:[...sources,...result.sources]};
}

function manualFlvSource(value, profile, now) {
  if (typeof value !== 'string' || value.length > 4096 || /[\r\n]/.test(value.trim())) return null;
  const raw = value.trim(), url = urlOf(raw);
  if (!url || url.protocol !== 'https:' || url.hash ||
      !/^[a-z0-9-]+\.flv\.huya\.com$/.test(url.hostname) ||
      !/^\/src\/333393123-333393123-[a-zA-Z0-9-]+\.flv$/.test(url.pathname) ||
      String(profile?.liveData?.uid) !== '333393123') return null;
  const times = url.searchParams.getAll('wsTime'), secrets = url.searchParams.getAll('wsSecret');
  if (times.length !== 1 || !/^[\da-f]{1,12}$/i.test(times[0]) ||
      secrets.length !== 1 || !secrets[0]) return null;
  const expiry = Number.parseInt(times[0], 16);
  if (!Number.isSafeInteger(expiry) || expiry * 1000 <= now + CACHE_MS) return null;
  const lines = profile?.stream?.flv?.multiLine;
  if (!Array.isArray(lines)) return null;
  const currentPaths = lines.flatMap(line => {
    const candidate = httpsPortal(line?.url);
    return candidate && /^[a-z0-9-]+\.flv\.huya\.com$/.test(candidate.hostname)
      ? [candidate.pathname] : [];
  });
  return currentPaths.includes(url.pathname) ? {url:raw, height:0, bitrate:0, format:'flv'} : null;
}

async function getHuyaProgramme(fetchPage, now, readManualSource) {
  const profile = (await readJson(fetchPage, PROFILE))?.data;
  const live = profile?.liveData;
  const state = profile?.realLiveStatus ?? profile?.liveStatus;
  const receivedAt = now();
  if (state === 'OFF') return result('offline', receivedAt);
  if ([profile,live,profile?.roomPay,profile?.stream].some(restricted)) return result('restricted', receivedAt);
  if (state === 'ON') {
    if ((live?.uid != null && String(live.uid)!==OWNER) ||
        (live?.profileRoom != null && String(live.profileRoom)!=='10188')) return result('unknown',receivedAt);
    const manual=manualFlvSource(await readManualSource().catch(()=>null),profile,receivedAt);
    const programme=result('live', receivedAt, String(live?.liveId || ''), null,
      [...(manual ? [manual] : []), ...liveFlvSources(profile,receivedAt), ...liveSources(profile.stream?.hls,receivedAt)]);
    const signedPage=await signedPageSources(fetchPage,now()).catch(()=>[]);
    if (signedPage.length) programme.signedPage=signedPage;
    return programme;
  }
  if (state !== 'REPLAY') return result('unknown', receivedAt);

  const id = urlOf(live?.hls)?.searchParams.get('vid') ?? urlOf(live?.hlsUrl)?.searchParams.get('vid');
  const uid = String(live?.uid ?? '');
  if (!/^\d{1,20}$/.test(id ?? '') || !/^\d{1,20}$/.test(uid)) return result('replay', receivedAt);

  const measuredAt = numberOrNull(live.updateCacheTime) * 1000;
  const position = measuredAt > 0 && measuredAt <= receivedAt + 5000 ? numberOrNull(live.videoSyncTime) : null;
  const asOf = position === null ? receivedAt : measuredAt;
  const request = new URL(MOMENT);
  request.searchParams.set('videoId', id);
  const moment = (await readJson(fetchPage, request.href).catch(error => {
    if (error.status===401 || error.status===403) throw error;
    return null;
  }))?.data?.moment;
  const info = moment?.videoInfo;
  if (String(info?.vid) !== id || String(moment?.uid) !== uid ||
      (String(info?.actorUid) !== uid && String(info?.uid) !== uid)) return result('replay', asOf, id, position);

  if ([moment,info].some(restricted)) return result('restricted',receivedAt);
  return result('replay', asOf, id, position, replaySources(info.definitions, uid,now()));
}

export function createHuyaProgrammeResolver(fetchPage = fetch, now = Date.now, {readManualSource = async () => null} = {}) {
  let cached;
  let expires = 0;
  let freshAfter = 0;
  let pending;
  return async function resolveHuyaProgramme({fresh = false} = {}) {
    if (pending) return signSources(await pending,now());
    const time=now();
    if (cached && time < freshAfter) {
      if (time >= expires) {
        const sources=cached.sources.filter(s => !s.expiresAt || time + EXPIRY_MARGIN_MS < s.expiresAt);
        if (sources.length !== cached.sources.length) cached = {...cached,sources};
      }
      return signSources(cached,time);
    }
    if (cached && !fresh && time < expires) return signSources(cached,time);
    pending = getHuyaProgramme(fetchPage, now, readManualSource)
      .catch(error => result(error.status===401 || error.status===403 ? 'restricted' : 'unknown', now()))
      .then(programme => {
        cached = programme;
        const received=now();
        expires = Math.min(received + CACHE_MS,
          ...programme.sources.filter(source => source.expiresAt).map(source => source.expiresAt - EXPIRY_MARGIN_MS));
        freshAfter = received + FRESH_INTERVAL_MS;
        pending = undefined;
        return programme;
      });
    return signSources(await pending,now());
  };
}

const VALID_HUYA_ROOM_ID = /^[a-zA-Z0-9_-]{1,32}$/;

function extractPageSigningLines(streamInfoList, now, streamPattern = /^[a-zA-Z0-9_-]{1,128}$/) {
  if (!Array.isArray(streamInfoList)) return [];
  return streamInfoList.flatMap(line => {
    if (restricted(line) || typeof line?.sFlvAntiCode !== 'string' ||
        typeof line?.sStreamName !== 'string' || line.sFlvUrlSuffix !== 'flv') return [];
    const base = httpsPortal(line.sFlvUrl);
    if (!base || !/^[a-z0-9-]+\.flv\.huya\.com$/.test(base.hostname) ||
        !['/src', '/huyalive'].includes(base.pathname) || base.search || base.hash ||
        !streamPattern.test(line.sStreamName)) return [];
    const params = new URLSearchParams(line.sFlvAntiCode.replaceAll('&amp;', '&'));
    const wsTime = params.get('wsTime'), fm = params.get('fm'), ctype = params.get('ctype') || 'huya_live';
    if (!wsTime || !fm || !/^[\w-]+$/.test(ctype)) return [];
    const url = new URL(`${base.href}/${line.sStreamName}.flv`);
    url.searchParams.set('wsTime', wsTime);
    const expiresAt = expiryOf(url, now);
    const prefix = Buffer.from(fm, 'base64').toString().split('_')[0];
    if (!expiresAt || !prefix || prefix.length > 256) return [];
    return [{base: url.origin + url.pathname, wsTime, expiresAt, prefix, ctype, fs: params.get('fs') || ''}];
  });
}

function liveGenericFlvSources(profile, now) {
  const flv = profile?.stream?.flv;
  if (!Array.isArray(flv?.multiLine) || restricted(flv)) return [];
  const rates = publicRates(flv.rateArray);
  if (flv.rateArray?.length && !rates.length) return [];
  const sources = new Map();
  for (const line of flv.multiLine) {
    const raw = line?.url;
    if (restricted(line) || typeof raw !== 'string' || raw.length > 4096 || /[\s\\]/.test(raw)) continue;
    const url = httpsPortal(raw);
    if (!url || url.hash || !/^[a-z0-9-]+\.flv\.huya\.com$/.test(url.hostname) ||
        !/^\/(?:src|huyalive)\/[a-zA-Z0-9_-]{1,128}\.flv$/.test(url.pathname)) continue;
    const expiresAt = expiryOf(url, now), secrets = url.searchParams.getAll('wsSecret');
    if (expiresAt === null || secrets.length > 1 || (secrets.length && (!secrets[0] || !expiresAt))) continue;
    const bitrate = sourceRatio(url, flv.rateArray, rates);
    if (bitrate === null) continue;
    sources.set(url.href, {url: url.href, format: 'flv', height: 0, bitrate, ...(expiresAt ? {expiresAt} : {})});
  }
  return [...sources.values()];
}

async function signedCustomPageSources(fetchPage, roomId, now) {
  const response = await fetchPage(`https://www.huya.com/${encodeURIComponent(roomId)}`, {
    redirect: 'error',
    headers: {'user-agent': 'Mozilla/5.0'},
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      throw Object.assign(new Error('Huya request restricted'), {status: response.status});
    }
    return {state: 'unknown', signedPage: [], profileRoom: null, liveId: ''};
  }
  const html = await response.text();
  const roomMatch = html.match(/var\s+TT_ROOM_DATA\s*=\s*(\{[^\n]+?\})\s*;/);
  const streamMatch = html.match(/stream:\s*(\{.+?\})\s*}\s*;/s);
  const room = roomMatch ? JSON.parse(roomMatch[1]) : null;
  const profileRoom = /^\d{1,12}$/.test(String(room?.profileRoom ?? '')) ? String(room.profileRoom) : null;
  if (restricted(room)) return {state: 'restricted', signedPage: [], profileRoom, liveId: ''};
  if (room?.state === 'OFF') return {state: 'offline', signedPage: [], profileRoom, liveId: ''};
  const stream = streamMatch ? JSON.parse(streamMatch[1]) : null;
  const entry = stream?.data?.[0];
  if (restricted(entry?.gameLiveInfo)) return {state: 'restricted', signedPage: [], profileRoom, liveId: ''};
  const liveId = String(entry?.gameLiveInfo?.liveId || '');
  const isLive = room ? (room.state === 'ON' && Boolean(room.isOn)) : Boolean(entry?.gameStreamInfoList?.length);
  if (!isLive) {
    return {state: room?.state === 'REPLAY' ? 'replay' : 'unknown', signedPage: [], profileRoom, liveId};
  }
  const signedPage = extractPageSigningLines(entry?.gameStreamInfoList, now);
  return {state: 'live', signedPage, profileRoom, liveId};
}

async function getHuyaRoom(fetchPage, roomId, now) {
  let pageInfo = null;
  let pageError = null;
  try {
    pageInfo = await signedCustomPageSources(fetchPage, roomId, now());
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error;
    pageError = error;
  }
  if (pageInfo?.state === 'restricted') return result('restricted', now());
  const numericId = /^\d{1,12}$/.test(roomId) ? roomId : pageInfo?.profileRoom;
  let profile = null;
  if (numericId) {
    try {
      profile = (await readJson(fetchPage, `https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${numericId}`))?.data;
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw error;
      if (!pageInfo && pageError) throw error;
    }
  }
  const receivedAt = now();
  const live = profile?.liveData;
  const profileState = profile?.realLiveStatus ?? profile?.liveStatus;
  if ([profile, live, profile?.roomPay, profile?.stream].some(restricted)) {
    return result('restricted', receivedAt);
  }
  if (profileState === 'OFF' || (!profile && pageInfo?.state === 'offline')) {
    return result('offline', receivedAt);
  }
  if (profileState === 'ON' || pageInfo?.state === 'live') {
    const sources = [
      ...(profile ? liveGenericFlvSources(profile, receivedAt) : []),
      ...(profile ? liveSources(profile.stream?.hls, receivedAt) : []),
    ];
    const programme = result('live', receivedAt, pageInfo?.liveId || String(live?.liveId || ''), null, sources);
    if (pageInfo?.signedPage?.length) programme.signedPage = pageInfo.signedPage;
    return programme;
  }
  if (profileState === 'REPLAY' || pageInfo?.state === 'replay') {
    const id = urlOf(live?.hls)?.searchParams.get('vid') ?? urlOf(live?.hlsUrl)?.searchParams.get('vid');
    const uid = String(live?.uid ?? '');
    if (!/^\d{1,20}$/.test(id ?? '') || !/^\d{1,20}$/.test(uid)) return result('replay', receivedAt);
    const measuredAt = numberOrNull(live.updateCacheTime) * 1000;
    const position = measuredAt > 0 && measuredAt <= receivedAt + 5000 ? numberOrNull(live.videoSyncTime) : null;
    const asOf = position === null ? receivedAt : measuredAt;
    const request = new URL(MOMENT);
    request.searchParams.set('videoId', id);
    const moment = (await readJson(fetchPage, request.href).catch(error => {
      if (error.status === 401 || error.status === 403) throw error;
      return null;
    }))?.data?.moment;
    const info = moment?.videoInfo;
    if (String(info?.vid) !== id || String(moment?.uid) !== uid ||
        (String(info?.actorUid) !== uid && String(info?.uid) !== uid)) return result('replay', asOf, id, position);
    if ([moment, info].some(restricted)) return result('restricted', receivedAt);
    return result('replay', asOf, id, position, replaySources(info.definitions, uid, now()));
  }
  return result(pageInfo?.state || 'unknown', receivedAt);
}

export function createHuyaRoomResolver(fetchPage = fetch, now = Date.now) {
  const rooms = new Map();
  return async function resolveHuyaRoom(roomId, {fresh = false} = {}) {
    if (typeof roomId !== 'string' || !VALID_HUYA_ROOM_ID.test(roomId)) {
      return result('unknown', now());
    }
    let entry = rooms.get(roomId);
    if (!entry) {
      if (rooms.size >= 32) rooms.delete(rooms.keys().next().value);
      entry = {cached: undefined, expires: 0, freshAfter: 0, pending: undefined};
      rooms.set(roomId, entry);
    }
    if (entry.pending) return signSources(await entry.pending, now());
    const time = now();
    if (entry.cached && time < entry.freshAfter) {
      if (time >= entry.expires) {
        const sources = entry.cached.sources.filter(s => !s.expiresAt || time + EXPIRY_MARGIN_MS < s.expiresAt);
        if (sources.length !== entry.cached.sources.length) entry.cached = {...entry.cached, sources};
      }
      return signSources(entry.cached, time);
    }
    if (entry.cached && !fresh && time < entry.expires) return signSources(entry.cached, time);
    entry.pending = getHuyaRoom(fetchPage, roomId, now)
      .catch(error => result(error.status === 401 || error.status === 403 ? 'restricted' : 'unknown', now()))
      .then(programme => {
        entry.cached = programme;
        const received = now();
        entry.expires = Math.min(received + CACHE_MS,
          ...programme.sources.filter(source => source.expiresAt).map(source => source.expiresAt - EXPIRY_MARGIN_MS));
        entry.freshAfter = received + FRESH_INTERVAL_MS;
        entry.pending = undefined;
        return programme;
      });
    return signSources(await entry.pending, now());
  };
}

export const resolveHuyaProgramme = createHuyaProgrammeResolver();
