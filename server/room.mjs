import http from 'node:http';
import { isIP } from 'node:net';
import vm from 'node:vm';
import { readFile, mkdir, link, unlink, writeFile, stat, rename } from 'node:fs/promises';
import { createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createWatchRelay } from './watch-relay.mjs';
import { createProgrammeClockRoute } from './programme-clock.mjs';
import { resolvePglLive } from './pgl-live.mjs';
import { networkInterfaces } from 'node:os';
import { createHuyaProgrammeResolver, createHuyaRoomResolver } from './huya-live.mjs';
import { createRoomAdmin } from './room-admin.mjs';
import { createHuyaDanmu } from './huya-danmu.mjs';
import { createBiliStreamResolver, getBiliSessionStatus, saveBiliSession, clearBiliSession, reencryptBiliSession, createBiliDanmu } from './bili-advent.mjs';
import { runSetupServer } from './room-setup.mjs';
import { createHostConsole } from './host-console.mjs';
import { createScreenShareController } from './screen-share.mjs';
import { createStaticResponder } from './static-assets.mjs';
import { createStateBatches } from './state-batches.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const commentaryPort = Number(process.env.COMMENTARY_PORT || 41733);
const root = path.resolve(directory, '..');
const derive = promisify(scrypt);
const serveStatic=createStaticResponder();
const dataDir = path.resolve(process.env.ROOM_DATA_DIR || path.join(directory, '.local'));
const resolveHuyaProgramme = createHuyaProgrammeResolver(fetch, Date.now, {
  readManualSource: () => readFile(path.join(dataDir, 'huya-live-url'), 'utf8'),
});
const resolveHuyaCustomRoom = createHuyaRoomResolver();
const configFile = path.join(dataDir, 'room.json');
const rawEnvCapacity = process.env.ROOM_CAPACITY;
const hasEnvCapacity = rawEnvCapacity !== undefined && rawEnvCapacity !== '';
const envCapacity = hasEnvCapacity ? Number(rawEnvCapacity) : 12;
if (!Number.isInteger(envCapacity) || envCapacity < 1 || envCapacity > 50) throw Error('Invalid ROOM_CAPACITY');
let capacity = envCapacity;
const host = process.env.ROOM_HOST || '127.0.0.1';
if (!isIP(host) && host !== 'localhost') throw Error('Invalid ROOM_HOST');
const port = Number(process.env.ROOM_PORT || 41732);
let publicOrigin = process.env.ROOM_PUBLIC_URL ? new URL(process.env.ROOM_PUBLIC_URL).origin : null;
if (publicOrigin && !publicOrigin.startsWith('https://')) throw Error('ROOM_PUBLIC_URL requires HTTPS');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid ROOM_PORT');

const hasConfigFile = await stat(configFile).then(() => true, () => false);
if (process.env.ROOM_SETUP_MODE === '1' && !hasConfigFile &&
    process.argv[2] !== '--set-show' && !process.argv.includes('--show-login')) {
  await runSetupServer({
    host,
    port,
    dataDir,
    root,
    defaultPublicOrigin: publicOrigin,
    defaultCapacity: envCapacity,
  });
}

async function roomConfig() {
  try { return JSON.parse(await readFile(configFile, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const id = process.env.ROOM_ID || String(randomInt(10000000, 100000000));
  if (!/^[0-9]{6,12}$/.test(id)) throw Error('ROOM_ID must be 6–12 digits');
  const generated = !process.env.ROOM_PASSWORD;
  const password = process.env.ROOM_PASSWORD || randomBytes(15).toString('base64url');
  if (password.length < 8 || Buffer.byteLength(password) > 256) throw Error('Password must have 8 characters or more, up to 256 bytes');
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(password, salt, 32)).toString('hex');
  const config = { version:1, id, salt, hash };
  // A generated password is available only to the host via --show-login.
  if (generated) config.ownerPassword = password;
  const temp = configFile + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(config), { flag:'wx', mode:0o600 });
  try { await link(temp, configFile); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  finally { await unlink(temp); }
  return JSON.parse(await readFile(configFile, 'utf8'));
}
const config = await roomConfig();
const startedAt = Date.now();
if (!hasEnvCapacity && Number.isInteger(config.capacity) && config.capacity >= 1 && config.capacity <= 50) {
  capacity = config.capacity;
}
let persistedPublicOrigin = (typeof config.publicOrigin === 'string' && config.publicOrigin.startsWith('https://')) ? config.publicOrigin : null;
if (!publicOrigin && persistedPublicOrigin) {
  publicOrigin = persistedPublicOrigin;
}
let hideIpOption = config.hideIpOption === true;
const roomPath = '/r/' + config.id + '/';
const showFile = path.join(dataDir, 'show.json');
const defaultShow = {showName:'电竞赛事直播', showNumber:'001'};
function displayText(value, max) {
  if(typeof value !== 'string') return '';
  const text = value.normalize('NFKC').trim();
  return Array.from(text).length <= max && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : '';
}
let showCache;
async function currentShow() {
  try {
    // The CLI can atomically replace this file while the room is running.
    const info = await stat(showFile,{bigint:true});
    const key = [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
    if (showCache?.key !== key) {
      const pending = readFile(showFile,'utf8').then(text=>{
        const value = JSON.parse(text);
        if (!displayText(value?.showName,80) || !displayText(value?.showNumber,24)) throw Error('Invalid show.json');
        return value;
      }).catch(error=>{
        if (showCache?.pending === pending) showCache = undefined;
        throw error;
      });
      showCache = {key,pending};
    }
    return await showCache.pending;
  } catch(error) {
    if(error.code === 'ENOENT') return defaultShow;
    throw error;
  }
}
if(process.argv[2] === '--set-show') {
  const showName = displayText(process.argv[3],80);
  const showNumber = displayText(process.argv[4] ?? (await currentShow()).showNumber,24);
  if(!showName || !showNumber || process.argv.length > 5) throw Error('Usage: node room.mjs --set-show "Show name" ["Show number"]');
  const temp = showFile + '.' + randomUUID() + '.tmp';
  await writeFile(temp,JSON.stringify({showName,showNumber}),{flag:'wx',mode:0o600});
  await rename(temp,showFile);
  console.log(JSON.stringify(await currentShow()));
  process.exit(0);
}
if (process.argv.includes('--show-login')) {
  console.log(JSON.stringify({roomId:config.id, url:(publicOrigin || 'http://127.0.0.1:' + port) + roomPath,
    password:config.ownerPassword || '(supplied by host during setup)'}, null, 2));
  process.exit(0);
}
const iceServers = JSON.parse(process.env.ROOM_ICE_SERVERS || '[]');
if (!Array.isArray(iceServers) || iceServers.some(s => !s || ![s.urls].flat().every(u=>typeof u==='string' && /^(stun|turn|turns):/.test(u)))) throw Error('Invalid ROOM_ICE_SERVERS');
const files = new Set(['index.html','room.css','room-ui.css','avatar.js','auditorium.js','lounge.js','programme-clock.js',
  'watch-sync.js','watch-controls.js','screen-share.js','huya-source.html','huya-source.js','huya-programme.js','huya-danmu.js','bili-programme.js','bili-commentary.js','bili-advent.js',
  'vendor/hls-1.6.13.min.js','vendor/HLS-LICENSE.txt','vendor/flv-1.6.2.min.js','vendor/FLV-LICENSE.txt','pgl-playlist.js','settings.js','pings.js','assets/audio/codex-complete.wav',
  'assets/audio/kook-mic-on.mp3','assets/audio/kook-mic-off.mp3','assets/audio/kook-ptt-start.mp3','assets/audio/kook-ptt-end.mp3','assets/audio/kook-user-join.mp3',
  'anime-ui.js','vendor/anime-waapi-4.5.0.js','vendor/ANIMEJS-LICENSE.md','vendor/uiverse/README.md','vendor/uiverse/LICENSE',
  ...['paper.webp','title.png','headset.png','match.png','members.png','controls.png','team.png','audio.png','done.png'].map(name=>'vendor/ticket/'+name),
  'spectator-props.js','spectator-editor.js','movement.js','gear-model.js','assets/gear/README.md','assets/gear/top-hat.json','assets/gear/sunglasses.json','cinema-visuals.js','ticket-model.js','inventory.js','inventory.css','broadcast.js','game.js','seat-navigation.js','speech.js','room-client.js','peers.js','voice.js','voice-worklet.js','noise.js','room-chat.js','room-chat.css','vendor/noise/rnnoise.wasm','vendor/noise/workletProcessor.js','vendor/noise/LICENSE','vendor/noise/SHIGUREDO-LICENSE.txt','vendor/noise/RNNOISE-LICENSE.txt','vendor/uiverse/CHAT-LICENSE','vendor/three.min.js']);
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.md':'text/plain; charset=utf-8','.txt':'text/plain; charset=utf-8','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg',
  '.mjs':'text/javascript; charset=utf-8','.bin':'application/octet-stream','.json':'application/json; charset=utf-8','.wav':'audio/wav','.mp3':'audio/mpeg','.wasm':'application/wasm'};
const validColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const sessions = new Map(), attempts = new Map(), members = new Map(), occupied = new Map();
const sessionSeconds=Number(process.env.ROOM_SESSION_SECONDS||43200);
if(!Number.isInteger(sessionSeconds)||sessionSeconds<1||sessionSeconds>604800) throw Error('Invalid ROOM_SESSION_SECONDS');
const sessionMs=sessionSeconds*1000;
let pendingLogins=0;
const tokenFor=req=>(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('cinema_session='))?.slice(15);
function session(req) {
  const key=tokenFor(req), s=sessions.get(key);
  if (s && s.until>Date.now()) return s;
  if (s) sessions.delete(key);
}
function originOK(req,required=false) {
  const origin=req.headers.origin;
  if (!origin) return !required;
  if (origin===publicOrigin || origin==='http://127.0.0.1:'+port || origin==='http://localhost:'+port) return true;
  if (host==='0.0.0.0' && !publicOrigin) {
    try {
      const parsed=new URL(origin);
      return (parsed.protocol==='http:' || parsed.protocol==='https:') && parsed.host===req.headers.host;
    } catch { return false; }
  }
  return false;
}
function hostOK(req) {
  const h=req.headers.host;
  if (!h || /[\s\p{Cc}\p{Cf}]/u.test(h)) return false;
  if (h==='127.0.0.1:'+port || h==='localhost:'+port || (publicOrigin && h===new URL(publicOrigin).host)) return true;
  return host==='0.0.0.0' && !publicOrigin;
}
function clientIp(req) {
  const forwarded=req.headers['x-real-ip'];
  if(process.env.ROOM_TRUST_PROXY==='1' && typeof forwarded==='string' && isIP(forwarded)) return forwarded;
  return String(req.socket?.remoteAddress || 'unknown');
}
function isSecureRequest(req, originStr=publicOrigin) {
  if(typeof req.headers.origin==='string' && req.headers.origin.startsWith('https://')) return true;
  if(process.env.ROOM_TRUST_PROXY==='1') {
    const proto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();
    if(proto==='https') return true;
  }
  if(!originStr) return false;
  try {
    const parsed=new URL(originStr);
    return parsed.protocol==='https:' && (req.headers.origin===originStr || req.headers.host===parsed.host);
  } catch { return false; }
}
const rememberName='cinema_remember_'+config.id;
const rememberSeconds=180*86400;
let rememberKey=createHmac('sha256',Buffer.from(config.hash,'hex')).update('cinema/remember/v1/'+config.id).digest();
const signRemember=payload=>createHmac('sha256',rememberKey).update(payload).digest();
let configWrites=Promise.resolve();
let showWrites=Promise.resolve();
let globalLoginFailures={count:0,until:0};
function saveRoomConfig() {
  const job=configWrites.then(async()=>{
    const next={
      version:config.version||1,
      id:config.id,
      salt:config.salt,
      hash:config.hash,
      capacity,
      ...(persistedPublicOrigin?{publicOrigin:persistedPublicOrigin}:{}),
      ...(hideIpOption?{hideIpOption:true}:{})
    };
    const temp=configFile+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temp,JSON.stringify(next),{flag:'wx',mode:0o600});
      await rename(temp,configFile);
    } catch(err) {
      await unlink(temp).catch(()=>{});
      throw err;
    }
  });
  configWrites=job.catch(()=>{});
  return job;
}
async function updateRoomPassword(newPassword) {
  const prevSecret=getBiliSecret();
  const salt=randomBytes(16).toString('hex');
  const hash=(await derive(newPassword,salt,32)).toString('hex');
  config.salt=salt;
  config.hash=hash;
  delete config.ownerPassword;
  await saveRoomConfig();
  rememberKey=createHmac('sha256',Buffer.from(hash,'hex')).update('cinema/remember/v1/'+config.id).digest();
  if(!admin?.getPersistKey?.()) {
    await reencryptBiliSession(dataDir,prevSecret,getBiliSecret()).catch(()=>{});
    biliResolver.clearCache();
  }
}
function issueRemember(name,now) {
  const payload=Buffer.from(JSON.stringify([name,now+rememberSeconds*1000,randomUUID()])).toString('base64url');
  return payload+'.'+signRemember(payload).toString('base64url');
}
function remembered(req) {
  const prefix=rememberName+'=';
  const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(prefix))?.slice(prefix.length);
  if(!token||token.length>700)return null;
  const parts=token.split('.');
  if(parts.length!==2||!/^[A-Za-z0-9_-]{43}$/.test(parts[1]))return null;
  const mac=Buffer.from(parts[1],'base64url');
  if(!timingSafeEqual(mac,signRemember(parts[0])))return null;
  try {
    const [name,expires]=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    return expires>Date.now()?name:null;
  } catch {return null;}
}
function cookie(req,value,lifetime,remember=false) {
  const secure=isSecureRequest(req,publicOrigin);
  return (remember?rememberName:'cinema_session')+'='+value+'; Path='+(remember?'/api/':'/')+'; HttpOnly; SameSite=Strict; Max-Age='+lifetime+(secure?'; Secure':'');
}
function detach(p) {
  if(!members.delete(p.id)) return;
  stateBatches.remove(p);
  for (const [id,entry] of activeMarks) {
    if (entry.mark.point.target?.id !== p.id) continue;
    clearTimeout(entry.timer);
    activeMarks.delete(id);
  }
  programmeClock.leave(p.id);
  watch.ended(p.id);
  screenShare.handleMemberLeave(p.id);
  p.pcmTargets.clear();
  for(const other of members.values()) other.pcmTargets.delete(p.id);
  if(p.seat!==null && occupied.get(p.seat)===p.id) occupied.delete(p.seat);
  broadcast({type:'peer-leave',id:p.id});
}
function endSession(p) {
  detach(p);
  p.ws.close(4001,'Login ended');
}
function reply(res,status,object) {
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
  res.end(JSON.stringify(object));
}
async function rawBody(req, maxBytes=3072) {
  let len=0, parts=[];
  for await(const chunk of req) {
    len+=chunk.length;
    if(len>maxBytes) throw Error('too_large');
    parts.push(chunk);
  }
  return Buffer.concat(parts,len);
}
async function body(req, maxBytes=3072) {
  return JSON.parse((await rawBody(req, maxBytes)).toString('utf8'));
}
let announcement=null;
function listAdminMembers() {
  return [...members.values()].map(m=>({
    id:m.id,name:m.name,seat:m.seat,team:m.team,micOpen:m.micOpen,muted:Boolean(m.adminMuted)
  }));
}
function kickMember(memberId,actorUser) {
  const target=members.get(memberId);
  if(!target)return {ok:false,status:404,error:'member_not_found'};
  if(actorUser && target.user.group===actorUser.group)return {ok:false,status:400,error:'cannot_kick_self'};
  const targetGroup=target.user.group;
  for(const [key,s] of sessions) if(s.group===targetGroup) sessions.delete(key);
  huyaDanmu.revokeGroup(targetGroup);
  biliDanmu.revokeGroup(targetGroup);
  for(const m of [...members.values()]) {
    if(m.user.group!==targetGroup) continue;
    send(m,{type:'kicked',reason:'已被房主移出房间'});
    m.ws.close(4002,'Kicked by host');
    detach(m);
  }
  return {ok:true};
}
function muteMember(memberId,muted,actorUser) {
  const target=members.get(memberId);
  if(!target)return {ok:false,status:404,error:'member_not_found'};
  if(actorUser && target.user.group===actorUser.group && muted)return {ok:false,status:400,error:'cannot_mute_self'};
  const targetGroup=target.user.group;
  const nextMuted=Boolean(muted);
  for(const m of members.values()) {
    if(m.user.group!==targetGroup) continue;
    m.adminMuted=nextMuted;
    send(m,{type:'admin-mute',muted:nextMuted});
    if(nextMuted) {
      m.micOpen=false;
      broadcast({type:'voice-presence',id:m.id,open:false});
    }
  }
  return {ok:true};
}
function muteAll(muted,actorUser) {
  const nextMuted=Boolean(muted);
  for(const m of members.values()) {
    if(actorUser && m.user.group===actorUser.group) continue;
    m.adminMuted=nextMuted;
    send(m,{type:'admin-mute',muted:nextMuted});
    if(nextMuted) {
      m.micOpen=false;
      broadcast({type:'voice-presence',id:m.id,open:false});
    }
  }
}
function setAnnouncement(text,from) {
  announcement=text ? {text,from,time:Date.now()} : null;
  broadcast({type:'announcement',announcement});
  return announcement;
}
const admin=await createRoomAdmin({
  dataDir,roomId:config.id,getPublicOrigin:()=>publicOrigin,session,originOK,body,reply,broadcast,
  listMembers:listAdminMembers,kickMember,muteMember,muteAll,
  getAnnouncement:()=>announcement,setAnnouncement,
  getCapacity:()=>capacity,
  async setCapacity(next){capacity=next; await saveRoomConfig();},
  updateRoomPassword,
  getClientIp:clientIp,
  isSecureRequest,
  async onAdminPasswordChange(prevPersistKey, nextPersistKey) {
    const prevSecret = prevPersistKey || Buffer.from(config.hash, 'hex');
    const nextSecret = nextPersistKey || Buffer.from(config.hash, 'hex');
    await reencryptBiliSession(dataDir, prevSecret, nextSecret).catch(()=>{});
    biliResolver.clearCache();
  }
});
function getBiliSecret() {
  return admin.getPersistKey?.() || Buffer.from(config.hash, 'hex');
}
const biliResolver=createBiliStreamResolver({ dataDir, getSecret: getBiliSecret });
function updateShowConfig(nextShow) {
  const job=showWrites.then(async()=>{
    const temp=showFile+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temp,JSON.stringify(nextShow),{flag:'wx',mode:0o600});
      await rename(temp,showFile);
      return await currentShow();
    } catch(err) {
      await unlink(temp).catch(()=>{});
      throw err;
    }
  });
  showWrites=job.catch(()=>{});
  return job;
}
function kickAllMembers() {
  const targets=[...members.values()];
  const groups=new Set(targets.map(t=>t.user.group));
  for(const g of groups) {
    for(const [key,s] of sessions) if(s.group===g) sessions.delete(key);
    huyaDanmu.revokeGroup(g);
    biliDanmu.revokeGroup(g);
  }
  for(const target of targets) {
    detach(target);
    target.ws.close(4002,'Kicked by host');
  }
  return targets.length;
}
function lanAddresses() {
  const result=[];
  for(const entries of Object.values(networkInterfaces())) {
    for(const info of entries||[]) {
      if(info.family==='IPv4' && !info.internal) result.push(info.address);
    }
  }
  return result;
}
let watch;
const screenShare=await createScreenShareController({
  dataDir,members,session,originOK,body,reply,broadcast,
  sendToMember:(target,event)=>send(target,event),
  getPublicOrigin:()=>publicOrigin,
  getIceServersFor:id=>iceFor(id),
  stopWatchRelay:()=>watch?.forceStop?.(),
  getClientIp:clientIp
});
const hostConsole=await createHostConsole({
  dataDir,roomId:config.id,host,port,startedAt,admin,originOK,
  body:req=>body(req,8192),reply,
  listMembers:listAdminMembers,kickMember,kickAllMembers,muteMember,muteAll,
  getAnnouncement:()=>announcement,setAnnouncement,
  getCapacity:()=>capacity,
  async setCapacity(next){capacity=next; await saveRoomConfig();},
  getPublicOrigin:()=>publicOrigin,
  getPersistedPublicOrigin:()=>persistedPublicOrigin,
  async setPublicOrigin(nextOrigin){
    persistedPublicOrigin=nextOrigin||null;
    if(nextOrigin) publicOrigin=nextOrigin;
    else if(process.env.ROOM_PUBLIC_URL) publicOrigin=new URL(process.env.ROOM_PUBLIC_URL).origin;
    else publicOrigin=null;
    await saveRoomConfig();
  },
  updateRoomPassword,
  getShow:currentShow,
  updateShow:updateShowConfig,
  getChatCount:()=>chatHistory.length,
  clearChatHistory:()=>{chatHistory.length=0;},
  getIceServers:()=>iceServers,
  getLanUrls:lanAddresses,
  getHideIpOption:()=>hideIpOption,
  async setHideIpOption(next){hideIpOption=Boolean(next); await saveRoomConfig();},
  getBiliAuthStatus:()=>getBiliSessionStatus(dataDir,{secret:getBiliSecret()}),
  async saveBiliAuth(sessdata,meta){
    const res=await saveBiliSession(dataDir,sessdata,{...meta,secret:getBiliSecret()});
    biliResolver.clearCache();
    return res;
  },
  async clearBiliAuth(){
    const res=await clearBiliSession(dataDir);
    biliResolver.clearCache();
    return res;
  },
  screenShare,
  hostToken:process.env.ROOM_HOST_TOKEN,
  getClientIp:clientIp,
  isSecureRequest
});
watch=createWatchRelay({
  members,broadcast,reply,body,session,originOK,
  channelManaged:admin.managed,
  canStart:(req,peerId,sessionId)=>screenShare.canStartRelay(req,peerId,sessionId),
  onIdle:screenShare.relayIdle,
  authorizeHost:req=>hostConsole.isAuthorized(req)
});
const programmeClock=createProgrammeClockRoute({members,session,body,reply,originOK});
const getDanmuCapacity=()=>Math.max(capacity,members.size);
const huyaDanmu=createHuyaDanmu({getCapacity:getDanmuCapacity});
const biliDanmu=createBiliDanmu({getCapacity:getDanmuCapacity});
const server = http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  try {
    if(!hostOK(req)) return reply(res,403,{error:'invalid_host'});
    const url=new URL(req.url,'http://localhost'), route=url.pathname;
    if(req.method==='GET' && route==='/api/programme')
      return reply(res,200,{videoId:await resolvePglLive()});
    if(route==='/api/huya'){
      if(req.method!=='GET') return reply(res,405,{error:'method_not_allowed'});
      return reply(res,200,await resolveHuyaProgramme({fresh:url.searchParams.get('fresh')==='1'}));
    }
    if(route==='/api/huya-stream'){
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      if(!session(req))return reply(res,401,{error:'login_required'});
      const roomId=String(url.searchParams.get('room')||'').trim();
      if(!/^[a-zA-Z0-9_-]{1,32}$/.test(roomId))return reply(res,400,{error:'invalid_room'});
      const allowed=admin.channel==='custom' && admin.customStream?.type==='huya' && admin.customStream.url===roomId;
      if(!allowed)return reply(res,403,{error:'room_not_allowed'});
      return reply(res,200,await resolveHuyaCustomRoom(roomId,{fresh:url.searchParams.get('fresh')==='1'}));
    }
    if(route==='/api/bili-advent'){
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      user.biliBudget??=newBucket(12);
      if(!take(user.biliBudget,1,12,performance.now()))return reply(res,429,{error:'rate_limited'});
      return reply(res,200,await biliResolver.resolveAdvent());
    }
    if(route==='/api/bili-stream'){
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      user.biliBudget??=newBucket(12);
      if(!take(user.biliBudget,1,12,performance.now()))return reply(res,429,{error:'rate_limited'});
      const roomId=String(url.searchParams.get('room')||'').trim();
      const allowed=roomId==='1883358196' || roomId==='21622811' ||
        (admin.channel==='custom' && admin.customStream?.type==='bili' && admin.customStream.url===roomId);
      if(!allowed)return reply(res,403,{error:'room_not_allowed'});
      return reply(res,200,await biliResolver.resolveStream(roomId));
    }
    if(route==='/api/bili-advent-danmu'){
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      return biliDanmu.route(req,res,{group:user.group,until:user.until});
    }
    if(route==='/api/huya-danmu'){
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      return huyaDanmu.route(req,res,{group:user.group,until:user.until});
    }
    if(route==='/api/programme/clock')return await programmeClock.route(req,res);
    if(route.startsWith('/api/commentary/')){
      const user=session(req);
      if(!user) return reply(res,401,{error:'login_required'});
      if(!originOK(req,req.method==='POST')) return reply(res,403,{error:'invalid_origin'});
      const match = route === '/api/commentary/match';
      if(match ? req.method!=='POST' : req.method!=='GET') return reply(res,405,{error:'method_not_allowed'});
      if(!match && !/^\/api\/commentary\/(status|live\.m3u8|segment-[a-f0-9]{32}-\d+\.ts)$/.test(route))
        return reply(res,404,{error:'not_found'});
      let matchBody=null;
      if(match) {
        user.commentaryBudget??=newBucket(8);
        if(!take(user.commentaryBudget,2,8,performance.now()))return reply(res,429,{error:'rate_limited'});
        matchBody=await rawBody(req,12288);
      }
      // Forward only fixed local resources, never viewer cookies or external URLs.
      const upstream=http.request({hostname:'127.0.0.1',port:commentaryPort,path:route,method:req.method,
        headers:match?{'content-type':'application/json','content-length':matchBody.length}:{}}, response=>{
        res.writeHead(response.statusCode,{'Content-Type':response.headers['content-type']||'application/octet-stream',
          'Cache-Control':response.headers['cache-control']||'no-store'});
        response.on('error',()=>res.destroy());
        response.pipe(res);
      });
      upstream.setTimeout(6500,()=>upstream.destroy());
      upstream.on('error',()=>{
        if(res.destroyed)return;
        if(res.headersSent)return res.destroy();
        if(route==='/api/commentary/status')return reply(res,200,{state:'unavailable'});
        reply(res,503,{error:'commentary_unavailable'});
      });
      res.on('close',()=>upstream.destroy());
      if(match) upstream.end(matchBody);
      else upstream.end();
      return;
    }
    if(route.startsWith('/api/watch/'))return await watch.route(req,res,url);
    if(route.startsWith('/api/screen-share/'))return await screenShare.route(req,res,route);
    if(route.startsWith('/api/admin/'))return await admin.route(req,res,route);
    if(route.startsWith('/api/host/'))return await hostConsole.route(req,res,route);
    if(req.method==='GET' && route==='/api/setup/status') return reply(res,200,{ok:true,needsSetup:false,mode:'room',roomId:config.id});
    if(req.method==='GET' && route==='/api/health') return reply(res,200,{ok:true,mode:'room'});
    if(req.method==='GET' && route==='/api/room') return reply(res,200,{roomId:config.id,capacity,count:members.size,channel:admin.channel,
      customStream:admin.customStream,hideIpOption,screenShare:screenShare.publicConfig(),authenticated:!!session(req),rememberedName:remembered(req),publicUrl:publicOrigin?publicOrigin+roomPath:null});
    if(req.method==='POST' && route==='/api/forget-login') {
      if(!originOK(req,true)) return reply(res,403,{error:'invalid_origin'});
      res.setHeader('Set-Cookie',cookie(req,'',0,true));
      return reply(res,200,{ok:true});
    }
    if(req.method==='POST' && route==='/api/logout') {
      if(!originOK(req,true)) return reply(res,403,{error:'invalid_origin'});
      const current=sessions.get(tokenFor(req));
      if(current) {
        for(const [key,s] of sessions) if(s.group===current.group) sessions.delete(key);
        huyaDanmu.revokeGroup(current.group);
        biliDanmu.revokeGroup(current.group);
        for(const p of members.values()) if(p.user.group===current.group) endSession(p);
      }
      res.setHeader('Set-Cookie',cookie(req,'',0));
      return reply(res,200,{ok:true});
    }
    if(req.method==='POST' && route==='/api/login') {
      if(!originOK(req)) return reply(res,403,{error:'invalid_origin'});
      if(!/^application\/json\b/i.test(req.headers['content-type']||'')) return reply(res,415,{error:'invalid_content_type'});
      const ip=clientIp(req);
      const now=Date.now();
      let limit=attempts.get(ip);
      if(!limit && attempts.size>=4096) {
        for(const [k,v] of attempts) if(v.until<=now) attempts.delete(k);
        if(attempts.size>=4096) return reply(res,429,{error:'rate_limited'});
      }
      if(!limit||limit.until<=now) attempts.set(ip,limit={n:0,until:now+60000});
      if(globalLoginFailures.until<=now) globalLoginFailures={count:0,until:now+60000};
      if(limit.n>=20 || globalLoginFailures.count>=120) return reply(res,429,{error:'rate_limited'});
      limit.n++;
      const data=await body(req);
      const name=typeof data?.name==='string'?data.name.normalize('NFKC').trim():'';
      if(!name || Array.from(name).length>24 || /[\p{Cc}\p{Cf}]/u.test(name)) {
        limit.n=Math.max(0,limit.n-1);
        return reply(res,400,{error:'invalid_name'});
      }
      if(typeof data.password!=='string'||Buffer.byteLength(data.password)>256) {
        globalLoginFailures.count++;
        return reply(res,401,{error:'invalid_credentials'});
      }
      if(pendingLogins>=8) return reply(res,429,{error:'rate_limited'});
      let accepted=false;
      if(data.password) {
        pendingLogins++;
        try {accepted=timingSafeEqual(await derive(data.password,config.salt,32),Buffer.from(config.hash,'hex'));}
        finally {pendingLogins--;}
      } else if(originOK(req,true)) {
        accepted=Boolean(remembered(req));
      }
      if(String(data.roomId)!==config.id || !accepted) {
        globalLoginFailures.count++;
        if(globalLoginFailures.count>=30) await new Promise(r=>setTimeout(r,Math.min(500,(globalLoginFailures.count-29)*25)));
        return reply(res,401,{error:'invalid_credentials'});
      }
      limit.n=Math.max(0,limit.n-1);
      if(members.size>=capacity) return reply(res,409,{error:'room_full'});
      const priorToken=tokenFor(req);
      const prior=session(req);
      const group=prior?.group || randomUUID();
      if(priorToken) sessions.delete(priorToken);
      const groupTokens=[...sessions.entries()].filter(([,s])=>s.group===group);
      while(groupTokens.length>=8) {
        const [evictKey]=groupTokens.shift();
        sessions.delete(evictKey);
      }
      if(sessions.size>=4096) {
        for(const [k,s] of sessions) if(s.until<=now) sessions.delete(k);
        if(sessions.size>=4096) {
          const activeGroups=new Set([...members.values()].map(m=>m.user.group));
          for(const [k,s] of sessions) {
            if(!activeGroups.has(s.group)) { sessions.delete(k); if(sessions.size<4096) break; }
          }
        }
        if(sessions.size>=4096) return reply(res,429,{error:'rate_limited'});
      }
      const token=randomBytes(32).toString('hex');
      const viewerId=typeof data.viewerId==='string' && /^[a-f0-9-]{36}$/i.test(data.viewerId) ? data.viewerId : group;
      const voiceKey=createHmac('sha256',config.hash).update(viewerId+'\0'+name).digest('hex').slice(0,32);
      const hideIP=data.hideIP===true;
      sessions.set(token,{name,voiceKey,hideIP,team:displayText(data.team,24)||'none',
        gear:prior?.voiceKey===voiceKey ? prior.gear : {head:null,face:null,body:null},
        avatarColor:validColor(data.avatarColor) ? data.avatarColor.toLowerCase() : '#15baa5',until:now+sessionMs,group});
      const cookies=[cookie(req,token,sessionSeconds)];
      if(data.remember===true)cookies.push(cookie(req,issueRemember(name,now),rememberSeconds,true));
      else if(data.remember===false)cookies.push(cookie(req,'',0,true));
      res.setHeader('Set-Cookie',cookies);
      return reply(res,200,{ok:true,roomId:config.id,name,hideIP});
    }
    if(req.method!=='GET' && req.method!=='HEAD') return reply(res,405,{error:'method_not_allowed'});
    if(route==='/setup' || route==='/setup/') {
      const tokenParam=url.searchParams.get('token');
      if(req.method==='GET' && tokenParam) {
        const setCookie=hostConsole.exchangeTokenCookie(req,tokenParam);
        if(setCookie) {
          res.writeHead(302,{Location:'/setup','Set-Cookie':setCookie,'Cache-Control':'no-store'});
          return res.end();
        }
      }
      const setupLocal=path.join(root,'setup.html');
      const setupHtml=await readFile(setupLocal);
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-length':setupHtml.length,'cache-control':'no-store'});
      return req.method==='HEAD' ? res.end() : res.end(setupHtml);
    }
    if(route===roomPath.slice(0,-1)) {res.writeHead(302,{Location:roomPath});return res.end();}
    const name=route.startsWith(roomPath)?route.slice(roomPath.length):route.slice(1);
    const file=name||'index.html';
    if(!files.has(file) && file!=='assets/cinema/semibot.bin' &&
      !/^assets\/(?:cinema|tickets|jerseys)\/[a-zA-Z0-9_-]+\.(?:webp|png|jpg|md|json)$/.test(file)) return reply(res,404,{error:'not_found'});
    const local=path.join(root,file);
    const ext=path.extname(file);
    const contentType=mime[ext] || 'text/plain; charset=utf-8';
    const extraHeaders=file==='huya-source.html'
      ? {'Content-Security-Policy':"default-src 'self' https: data: blob:; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline'; frame-src https: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'self'; worker-src 'self' blob:"}
      : {};
    return await serveStatic(req,res,local,contentType,extraHeaders);
  } catch(e) {
    if(!res.headersSent) reply(res,e.code==='ENOENT'?404:e.message==='too_large'?413:400,{error:e.code==='ENOENT'?'not_found':'bad_request'});
  }
});
server.headersTimeout=10000;
server.requestTimeout=15000;
server.maxHeadersCount=50;
const model={};
vm.runInNewContext(await readFile(path.join(root,'auditorium.js'),'utf8'),{window:model},{timeout:1000});
vm.runInNewContext(await readFile(path.join(root,'seat-navigation.js'),'utf8'),{window:model},{timeout:1000});
const cinemaPlan=model.CINEMA_PLAN;
const seatWalkspace=model.createSeatWalkspace(cinemaPlan);
const validSeats=new Set(cinemaPlan.seats.map(s=>s.label));
const ticketDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const turnUrls=(process.env.ROOM_TURN_URLS||'').split(',').map(s=>s.trim()).filter(Boolean);
const turnSecret=process.env.ROOM_TURN_SECRET;
if(turnUrls.length && (!turnSecret || turnUrls.some(u=>!/^turns?:/.test(u)))) throw Error('TURN URLs require a shared secret');
function iceFor(id) {
  if(!turnUrls.length) return iceServers;
  const username=(Math.floor(Date.now()/1000)+12*3600)+':'+id;
  const credential=createHmac('sha1',turnSecret).update(username).digest('base64');
  return [...iceServers,{urls:turnUrls,username,credential}];
}
const wss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});
const hostScreenWss=new WebSocketServer({noServer:true,maxPayload:65536,perMessageDeflate:false});
hostScreenWss.on('connection',(ws,auth)=>{
  let credits=300,last=Date.now();
  hostConsole.registerHostSocket(ws);
  const expiry=setTimeout(()=>ws.close(4001,'Host auth expired'),Math.max(0,auth.expiresAt-Date.now()));
  expiry.unref();
  ws.on('error',()=>ws.terminate());
  ws.on('message',(raw,isBinary)=>{
    if(!hostConsole.isEpochValid(auth.epoch) || Date.now()>=auth.expiresAt) return ws.close(4001,'Host auth revoked');
    if(isBinary)return;
    const now=Date.now();
    credits=Math.min(300,credits+(now-last)*0.25)-1;last=now;
    if(credits<0)return ws.close(1008,'Rate limit');
    let m;try{m=JSON.parse(raw.toString());}catch{return ws.close(1007,'Invalid JSON');}
    if(!m||typeof m!=='object')return;
    if(m.type==='host-screen-start'){
      const started=screenShare.startShare({
        sharerId:'host',sharerName:'房主',isHost:true,
        maxBandwidthMbps:m.maxBandwidthMbps,maxBitrateMbps:m.maxBitrateMbps,hostWs:ws
      });
      if(ws.readyState===WebSocket.OPEN){
        ws.send(JSON.stringify({type:'host-screen-started',...started}));
      }
    }else if(m.type==='host-screen-stop'){
      screenShare.stopShare('stopped_by_host');
    }else if(m.type==='screen-signal'){
      screenShare.routeSignal({fromId:'host',message:m});
    }
  });
  ws.once('close',()=>{
    clearTimeout(expiry);
    hostConsole.unregisterHostSocket(ws);
    screenShare.detachHostSocket(ws);
  });
});
server.on('upgrade',(req,socket,head)=>{
  const deny=(code,reason)=>socket.end('HTTP/1.1 '+code+' '+reason+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  if(!hostOK(req)||!originOK(req,true)) return deny(403,'Forbidden');
  if(req.url==='/ws-host-screen'){
    const auth=hostConsole.verifyAuth(req);
    if(!auth.ok) return deny(403,'Forbidden');
    return hostScreenWss.handleUpgrade(req,socket,head,ws=>hostScreenWss.emit('connection',ws,auth));
  }
  const user=session(req);
  if(req.url!=='/ws') return deny(404,'Not Found');
  if(!user) return deny(401,'Unauthorized');
  if(members.size>=capacity) return deny(503,'Room Full');
  const abort=()=>socket.destroy();
  socket.once('error',abort);
  currentShow().then(show=>{
    if(!socket.writable || !socket.readable || !server.listening) return abort();
    // Another admission, logout or capacity change can complete during disk I/O.
    if(session(req)!==user) return deny(401,'Unauthorized');
    if(!hostOK(req)||!originOK(req,true)) return deny(403,'Forbidden');
    if(members.size>=capacity) return deny(503,'Room Full');
    socket.off('error',abort);
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,user,show));
  },()=>deny(503,'Show Unavailable')).catch(abort);
});
function brief(p) {return {id:p.id,name:p.name,voiceKey:p.user.voiceKey,hideIP:p.user.hideIP,team:p.team,avatarColor:p.avatarColor,gear:p.gear,propDesign:p.propDesign,ticket:p.ticket,seat:p.seat,state:p.state,micOpen:p.micOpen};}
function canSend(p) {
  if(p.ws.readyState!==WebSocket.OPEN) return false;
  if(p.ws.bufferedAmount>512*1024) {p.ws.terminate();return false;}
  return true;
}
function send(p,event) {
  stateBatches.flush();
  if(canSend(p)) p.ws.send(JSON.stringify(event));
}
function broadcast(event,exclude) {
  stateBatches.flush();
  let payload;
  for(const p of members.values()) {
    if(p===exclude || !canSend(p)) continue;
    // Reuse the UTF-8 bytes, but keep the text opcode. Binary frames are PCM.
    payload??=Buffer.from(JSON.stringify(event));
    p.ws.send(payload,{binary:false});
  }
}
const markLifetimeMs=5000, markLimit=3, markBurst=4, marksPerSecond=4;
const activeMarks=new Map();
const avatarMarkParts=new Set([484,485,486,488,489,490,492,494,495,496,497,498,499,500,501,502,584,585,592,601,602,692]);
function markSnapshot(now) {
  return [...activeMarks.values()].filter(entry=>entry.expiresAt>now).map(({mark,expiresAt})=>({
    ...mark,remainingMs:Math.ceil(expiresAt-now),replacesId:null
  }));
}
function placeMark(p,point) {
  const now=performance.now();
  if(!point) return;
  const {x,y,z}=point;
  const {bounds,ceilingY,floorHeight,spectatorScale}=cinemaPlan;
  // Include the faces of the outer walls, floor and ceiling in the markable space.
  const margin=0.2;
  if(![x,y,z].every(Number.isFinite) || x<bounds.minX-margin || x>bounds.maxX+margin ||
    z<bounds.minZ-margin || z>bounds.maxZ+margin || y< -margin || y>ceilingY+margin) return;
  const target=point.target;
  if(target && (!members.has(target.id) || !avatarMarkParts.has(target.part) ||
    !target.local || ![target.local.x,target.local.y,target.local.z].every(v=>Number.isFinite(v) && Math.abs(v)<=2) ||
    !target.normal || ![target.normal.x,target.normal.y,target.normal.z].every(Number.isFinite) ||
    Math.abs(Math.hypot(target.normal.x,target.normal.y,target.normal.z)-1)>.01)) return;
  if(!take(p.markBudget,marksPerSecond,markBurst,now)) return;
  const oldest=[...activeMarks.values()].filter(entry=>entry.mark.playerId===p.id && entry.expiresAt>now);
  const replaced=oldest.length>=markLimit ? oldest[0] : null;
  if(replaced) {
    clearTimeout(replaced.timer);
    activeMarks.delete(replaced.mark.id);
  }
  const pose=p.state;
  const origin={x:pose.x,y:floorHeight(pose.x,pose.z)+pose.jumpHeight+
    spectatorScale*(1.24-0.94*pose.crouch)+0.04*pose.seated,z:pose.z};
  const hitPoint={x,y,z};
  if(target) {
    const {id,part,local,normal}=target;
    hitPoint.target={id,part,local:{x:local.x,y:local.y,z:local.z},normal:{x:normal.x,y:normal.y,z:normal.z}};
  } else if(point.screen===true && Math.abs(x-cinemaPlan.screen.x)<=cinemaPlan.screen.width/2+.001 &&
    Math.abs(y-cinemaPlan.screen.y)<=cinemaPlan.screen.height/2+.001 && Math.abs(z-cinemaPlan.screen.z)<.2) hitPoint.screen=true;
  const normal=point.normal;
  if(normal && [normal.x,normal.y,normal.z].every(Number.isFinite)) {
    const length=Math.hypot(normal.x,normal.y,normal.z);
    if(Math.abs(length-1)<=0.01) {
      hitPoint.normal={x:normal.x/length,y:normal.y/length,z:normal.z/length};
    }
  }
  const mark={id:randomUUID(),playerId:p.id,point:hitPoint,origin,remainingMs:markLifetimeMs,replacesId:replaced?.mark.id ?? null};
  const timer=setTimeout(()=>activeMarks.delete(mark.id),markLifetimeMs);
  timer.unref();
  activeMarks.set(mark.id,{mark,timer,expiresAt:now+markLifetimeMs});
  broadcast({type:'mark',mark});
}
const headerBytes=36, pcmBytes=1280;
// Reserved destination, distinct from every member UUID. Receivers still see the source UUID.
const pcmFanoutId='*'.repeat(headerBytes);
function newBucket(capacity) {return {tokens:capacity,last:performance.now()};}
function take(bucket,rate,capacity,now) {
  bucket.tokens=Math.min(capacity,bucket.tokens+(now-bucket.last)*rate/1000);
  bucket.last=now;
  if(bucket.tokens<1)return false;
  bucket.tokens--;return true;
}
function relayAudio(p,frame) {
  if(p.adminMuted) return;
  if(frame.length!==headerBytes+pcmBytes) return p.ws.close(1003,'Invalid PCM frame');
  const now=performance.now();
  // Keep the existing input limit for clients sending separate directed frames.
  if(!take(p.pcmBudget,300,64,now))return p.ws.close(1008,'Audio rate limit');
  const targetId=frame.toString('latin1',0,headerBytes);
  frame.write(p.id,0,headerBytes,'ascii');
  if(targetId===pcmFanoutId) {
    for(const [id,budget] of p.pcmTargets) deliverAudio(id,budget,frame,now);
  } else {
    deliverAudio(targetId,p.pcmTargets.get(targetId),frame,now);
  }
}
function deliverAudio(targetId,budget,frame,now) {
  if(!budget || !take(budget,25,4,now))return;
  const target=members.get(targetId);
  // Drop stale voice before it can congest seat/state updates on the shared socket.
  if(!target || target.ws.readyState!==WebSocket.OPEN || target.ws.bufferedAmount>16*1024)return;
  target.ws.send(frame,{binary:true,compress:false});
}
const stateBounds={x:[cinemaPlan.bounds.minX,cinemaPlan.bounds.maxX],z:[cinemaPlan.bounds.minZ,cinemaPlan.bounds.maxZ],yaw:[-Math.PI,Math.PI],speed:[0,8],stride:[-2*Math.PI,2*Math.PI],
 seated:[0,1],heldTicket:[0,1],ticketShow:[0,1],ticketInspect:[0,1],jumpHeight:[0,3],jump:[-1,1],cheer:[-1,1],turn:[-1,1],headTurn:[-1,1],stopPulse:[0,1],crouch:[0,1],speech:[0,1],gazeX:[-1,1],gazeY:[-1,1]};
const stateFields=Object.entries(stateBounds);
const stateBatches=createStateBatches({members,canSend,fields:[...Object.keys(stateBounds),'item','raised']});
function position(data,hasSeat) {
  if(!data||typeof data!=='object'||!Number.isFinite(data.x)||!Number.isFinite(data.z)||!Number.isFinite(data.yaw)) return null;
  const state={};
  for(const [k,[min,max]] of stateFields) {
    const v=data[k]??(k==='cheer'||k==='jump'?-1:0);
    if(!Number.isFinite(v)) return null;
    state[k]=Math.min(max,Math.max(min,v));
  }
  state.item=['artboard','lightboard','flashlight','binoculars'].includes(data.item)?data.item:'';
  state.raised=Boolean(state.item) && data.raised===true;
  state.heldTicket=Number(state.heldTicket>=0.5);
  if(!hasSeat) state.seated=0;
  else {state.jumpHeight=0;state.jump=-1;}
  return state;
}
const blendedFields=new Set(['turn','headTurn','stopPulse','gazeX','gazeY']);
function sameSilentPose(previous,state) {
  // Even a constant nonzero level refreshes the client's speech timer.
  if(state.speech!==0)return false;
  // Client easing can continue long after movement stops. Compare to the last
  // broadcast so small changes accumulate. Never apply a tolerance to position.
  for(const key in state) {
    if(state[key]===previous[key])continue;
    if(!blendedFields.has(key) || Math.abs(state[key]-previous[key])>=1e-9)return false;
  }
  return true;
}
// Canvas exports a baseline frame with a single interleaved scan.
function validBoardArt(uri) {
  if(uri==='')return true;
  const prefix='data:image/jpeg;base64,';
  if(typeof uri!=='string' || uri.length>24000 || !uri.startsWith(prefix))return false;
  const encoded=uri.slice(prefix.length), data=Buffer.from(encoded,'base64');
  if(data.toString('base64')!==encoded || data.length<16 ||
    data.readUInt16BE(0)!==0xffd8 || data.readUInt16BE(data.length-2)!==0xffd9)return false;
  let frame=false;
  for(let i=2;i+4<data.length;) {
    if(data[i++]!==0xff)return false;
    const marker=data[i++], size=data.readUInt16BE(i);
    if(size<2 || i+size>data.length-2)return false;
    if(marker===0xc0) {
      if(frame || size<11 || data[i+2]!==8)return false;
      const h=data.readUInt16BE(i+3), w=data.readUInt16BE(i+5);
      if(!w || w>512 || !h || h>384 || size!==8+3*data[i+7])return false;
      frame=true;
    } else if(marker===0xda) {
      if(!frame || size<8 || size!==6+2*data[i+2] || i+size>=data.length-2)return false;
      for(let j=i+size;j<data.length-2;j++) {
        if(data[j]!==0xff)continue;
        const next=data[++j];
        if(next!==0 && !(next>=0xd0 && next<=0xd7))return false;
      }
      return true;
    } else if(![0xdb,0xc4,0xdd,0xfe].includes(marker) && !(marker>=0xe0 && marker<=0xef))return false;
    i+=size;
  }
  return false;
}
function signal(m) {
  if(m.description) {
    const {type,sdp}=m.description;
    if((type==='offer'||type==='answer')&&typeof sdp==='string'&&sdp.length<=26000) return {description:{type,sdp}};
    return null;
  }
  if(m.candidate===null) return {candidate:null};
  if(m.candidate && typeof m.candidate.candidate==='string' && m.candidate.candidate.length<=2048) {
    const {candidate,sdpMid,sdpMLineIndex,usernameFragment}=m.candidate;
    if((sdpMid!=null && (typeof sdpMid!=='string'||sdpMid.length>256))||
      (sdpMLineIndex!=null && (!Number.isInteger(sdpMLineIndex)||sdpMLineIndex<0||sdpMLineIndex>128))||
      (usernameFragment!=null && (typeof usernameFragment!=='string'||usernameFragment.length>256))) return null;
    return {candidate:{candidate,sdpMid,sdpMLineIndex,usernameFragment}};
  }
  return null;
}
const chatHistory=[];
wss.on('connection',(ws,user,show)=>{
  const issued=new Set([...members.values()].map(member=>member.ticket.seat));
  const available=cinemaPlan.seats.filter(seat=>!issued.has(seat.label));
  const seat=available[randomInt(available.length)];
  const canSit=!occupied.has(seat.label);
  const arrival=canSit?{x:seat.x,z:seat.z,yaw:Math.atan2(Math.sin(seat.yaw),Math.cos(seat.yaw))}:seatWalkspace.ticketApproach(seat);
  const state=position({...arrival,
    seated:Number(canSit),heldTicket:1,ticketShow:Number(!canSit)},canSit);
  const now=new Date();
  const ticket={id:randomUUID(),roomId:config.id,username:user.name,team:user.team,seat:seat.label,
    date:ticketDate.format(now),issuedAt:now.toISOString(),showName:show.showName,showNumber:show.showNumber};
  const p={id:randomUUID(),name:user.name,user,ws,team:user.team,avatarColor:user.avatarColor,gear:user.gear,ticket,seat:canSit?seat.label:null,
    state,micOpen:null,adminMuted:false,alive:true,propDesign:{team:user.team,art:''},designBudget:newBucket(4),
    pcmTargets:new Map(),pcmBudget:newBucket(64),markBudget:newBucket(markBurst),chatBudget:newBucket(4),screenSignalBudget:newBucket(400)};
  if(canSit) occupied.set(p.seat,p.id);
  members.set(p.id,p);
  const expiry=setTimeout(()=>endSession(p),Math.max(0,user.until-Date.now()));
  expiry.unref();
  send(p,{type:'welcome',selfId:p.id,roomId:config.id,channel:admin.channel,customStream:admin.customStream,announcement,ticket,peers:[...members.values()].map(brief),
    iceServers:iceFor(p.id),pcmFanoutId,stateBatch:stateBatches.offer,marks:markSnapshot(performance.now()),chat:chatHistory,screenShare:screenShare.publicState()});
  broadcast({type:'peer-join',peer:brief(p)},p);
  screenShare.handleMemberJoin(p);
  ws.on('error',()=>ws.terminate());
  ws.on('pong',()=>{p.alive=true;});
  let credits=100,last=Date.now(),nextState=0;
  ws.on('message',(raw,isBinary)=>{
    if(!members.has(p.id))return;
    if(user.until<=Date.now())return endSession(p);
    if(isBinary) return relayAudio(p,raw);
    let m;try{m=JSON.parse(raw.toString());}catch{return ws.close(1007,'Invalid JSON');}
    if(!m||typeof m!=='object') return;
    if(m.type==='screen-signal'){
      const rate=screenShare.isActiveSharer(p.id)?120:20;
      if(!take(p.screenSignalBudget,rate,400,performance.now()))return ws.close(1008,'Rate limit');
      screenShare.routeSignal({fromId:p.id,message:m});
      return;
    }
    const now=Date.now();
    credits=Math.min(100,credits+(now-last)*.05)-1;last=now;
    if(credits<0) return ws.close(1008,'Rate limit');
    if(m.type==='state-batch'){
      stateBatches.enable(p,m.version);
    }else if(m.type==='screen-share-stop'){
      if(screenShare.isActiveSharer(p.id,m.sessionId)) screenShare.stopShare('stopped_by_sharer');
    }else if(m.type==='chat'){
      if(typeof m.text!=='string')return;
      if(!take(p.chatBudget,0.5,4,performance.now()))return send(p,{type:'chat-rejected',reason:'发送太频繁，请稍等'});
      const text=m.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
      if(!text || [...text].length>30)return send(p,{type:'chat-rejected',reason:'消息须为 1 至 30 字'});
      const item={id:randomUUID(),sender:p.name,color:p.avatarColor,text,time:Date.now()};
      chatHistory.push(item);if(chatHistory.length>60)chatHistory.shift();
      broadcast({type:'chat',item});
    }else if(m.type==='support'){
      if(typeof m.team!=='string')return;
      const team=m.team.normalize('NFKC').trim();
      if(!team || Array.from(team).length>24 || /[\p{Cc}\p{Cf}]/u.test(team) || team===p.team)return;
      p.team=team;
      user.team=team;
      broadcast({type:'support',id:p.id,team});
    }else if(m.type==='avatar-color'){
      if(!validColor(m.color)) return;
      const color=m.color.toLowerCase();
      if(color===p.avatarColor)return;
      p.avatarColor=user.avatarColor=color;
      broadcast({type:'avatar-color',id:p.id,color});
    }else if(m.type==='gear'){
      const {head=null,face=null,body=null}=m.gear || {};
      if(![null,'top-hat','red-hat'].includes(head) || ![null,'sunglasses'].includes(face) || ![null,'team-jersey'].includes(body)) return;
      if(head===p.gear.head && face===p.gear.face && body===(p.gear.body ?? null))return;
      p.gear=user.gear={head,face,body};
      broadcast({type:'gear',id:p.id,gear:p.gear});
    }else if(m.type==='prop-design'){
      if(!take(p.designBudget,2,4,performance.now()))return;
      const {team,art}=m.design || {};
      if(typeof team!=='string' || [...team].length>24 || /[\p{Cc}\p{Cf}]/u.test(team) || !validBoardArt(art))return;
      if(team===p.propDesign.team && art===p.propDesign.art)return;
      p.propDesign={team,art};
      broadcast({type:'prop-design',id:p.id,design:p.propDesign},p);
    }else if(m.type==='voice-presence'){
      if(typeof m.open!=='boolean')return;
      if(p.adminMuted && m.open)return;
      if(p.micOpen===m.open)return;
      p.micOpen=m.open;
      broadcast({type:'voice-presence',id:p.id,open:m.open},p);
    }else if(m.type==='state'){
      if(now<nextState)return;
      const state=position(m.state,p.seat!==null);
      if(!state)return;
      nextState=now+35;
      if(sameSilentPose(p.state,state))return;
      p.state=state;
      stateBatches.publish(p,state);
    }else if(m.type==='mark'){
      placeMark(p,m.point);
    }else if(m.type==='seat'){
      const req=m.requestId;
      if(!((typeof req==='string'&&req.length<=80)||Number.isSafeInteger(req)||req==null))return;
      const seat=m.seat;
      const denied=reason=>send(p,{type:'seat-denied',seat:typeof seat==='string'?seat.slice(0,8):null,requestId:req,reason});
      if(seat!==null&&!validSeats.has(seat))return denied('invalid_seat');
      if(seat!==null&&occupied.has(seat)&&occupied.get(seat)!==p.id)return denied('occupied');
      if(p.seat!==null) occupied.delete(p.seat);
      p.seat=seat;if(seat!==null) occupied.set(seat,p.id);
      broadcast({type:'seat',id:p.id,seat,requestId:req});
    }else if(m.type==='voice-fallback' && m.to!==p.id && typeof m.enabled==='boolean'){
      const source=members.get(m.to);
      if(!source || source.pcmTargets.has(p.id)===m.enabled)return;
      if(m.enabled) source.pcmTargets.set(p.id,newBucket(4));
      else source.pcmTargets.delete(p.id);
      send(source,{type:'voice-fallback',from:p.id,enabled:m.enabled});
    }else if(m.type==='voice-signal'&&m.to!==p.id){
      const to=members.get(m.to);
      if(!to||p.user.hideIP||to.user.hideIP)return;
      const payload=signal(m);
      if(payload)send(to,{type:'voice-signal',from:p.id,...payload});
    }
  });
  ws.once('close',()=>{
    clearTimeout(expiry);detach(p);
  });
});
const maintenance=setInterval(()=>{
  const now=Date.now();
  for(const [token,s] of sessions) if(s.until<=now) sessions.delete(token);
  for(const [ip,limit] of attempts) if(limit.until<=now)attempts.delete(ip);
  for(const p of members.values()) {
    if(!p.alive){p.ws.terminate();continue;}
    p.alive=false;p.ws.ping();
  }
},20000);
maintenance.unref();
server.on('error',e=>{console.error('Room service:',e.message);process.exit(1);});
server.listen(port,host,()=>{
  console.log('Cinema room '+config.id+' listening on http://'+host+':'+port+roomPath);
  console.log('Host console token saved to '+hostConsole.hostTokenPath);
  console.log('CLI: node server/cli.mjs status  (help: node server/cli.mjs help)');
});
function stop(){clearInterval(maintenance);huyaDanmu.close();biliDanmu.close();programmeClock.close();watch.close();for(const p of members.values())p.ws.terminate();for(const ws of hostScreenWss.clients)ws.terminate();wss.close();hostScreenWss.close();server.close();server.closeAllConnections();}
process.once('SIGINT',stop);process.once('SIGTERM',stop);
