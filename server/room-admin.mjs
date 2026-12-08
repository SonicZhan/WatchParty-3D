import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFile,rename,unlink,writeFile} from 'node:fs/promises';
import path from 'node:path';

const channels=new Set(['zh','zh-official','en','huya','bili1883358196','custom']);
const customTypes=new Set(['bili','huya','hls','flv','iframe']);
const grantMs=10*60_000;
const persistSeconds=180*86400;

async function optionalFile(filename) {
  try {return await readFile(filename,'utf8');}
  catch(error) {if(error.code==='ENOENT')return null;throw error;}
}

function cleanText(value,max) {
  if(typeof value!=='string')return '';
  const text=value.normalize('NFKC').trim();
  return Array.from(text).length<=max && !/[\p{Cc}\p{Cf}]/u.test(text) ? text : '';
}

export function validateCustomStream(input) {
  if(!input || typeof input!=='object')return null;
  const type=input.type;
  if(!customTypes.has(type))return null;
  const rawUrl=typeof input.url==='string' ? input.url.trim() : '';
  if(!rawUrl || rawUrl.length>2048 || /[\p{Cc}\p{Cf}\s]/u.test(rawUrl))return null;
  const label=cleanText(typeof input.label==='string' ? input.label : '',40) || '自定义直播源';
  if(type==='bili') {
    let roomId='';
    if(/^[0-9]{1,12}$/.test(rawUrl)) roomId=rawUrl;
    else {
      try {
        const parsed=new URL(rawUrl);
        if(parsed.protocol==='https:' && parsed.hostname==='live.bilibili.com') {
          const match=parsed.pathname.match(/^\/([0-9]{1,12})(?:\/|$)/);
          if(match) roomId=match[1];
        }
      } catch {return null;}
    }
    if(!roomId)return null;
    return {type:'bili',url:roomId,label};
  }
  if(type==='huya') {
    let roomId='';
    if(/^[a-zA-Z0-9_-]{1,32}$/.test(rawUrl)) roomId=rawUrl;
    else {
      try {
        const parsed=new URL(rawUrl);
        if(parsed.protocol==='https:') {
          if(['www.huya.com','huya.com','m.huya.com'].includes(parsed.hostname)) {
            const match=parsed.pathname.match(/^\/([a-zA-Z0-9_-]{1,32})(?:\/|$)/);
            if(match) roomId=match[1];
          } else if(parsed.hostname==='liveshare.huya.com') {
            const match=parsed.pathname.match(/^\/iframe\/([a-zA-Z0-9_-]{1,32})(?:\/|$)/);
            if(match) roomId=match[1];
          }
        }
      } catch {return null;}
    }
    if(!roomId)return null;
    return {type:'huya',url:roomId,label};
  }
  let parsed;
  try {parsed=new URL(rawUrl);} catch {return null;}
  if(parsed.username || parsed.password)return null;
  const isLocalHttp=parsed.protocol==='http:' && (parsed.hostname==='127.0.0.1' || parsed.hostname==='localhost');
  if(parsed.protocol!=='https:' && !isLocalHttp)return null;
  return {type,url:parsed.href,label};
}

export async function createRoomAdmin({
  dataDir,roomId='',publicOrigin='',getPublicOrigin=null,session,originOK,body,reply,broadcast,
  listMembers=()=>[],kickMember,muteMember,muteAll,
  getAnnouncement=()=>null,setAnnouncement,
  getCapacity=()=>12,setCapacity,updateRoomPassword,
  getClientIp=req=>String(req.socket?.remoteAddress || 'unknown'),
  isSecureRequest=(req,originStr)=>Boolean(originStr && (req.headers.origin===originStr || req.headers.host===new URL(originStr).host)),
  onAdminPasswordChange=null
}) {
  const resolvePublicOrigin = typeof getPublicOrigin === 'function' ? getPublicOrigin : () => publicOrigin;
  const filename=path.join(dataDir,'channel.json');
  const saved=await optionalFile(filename);
  let channel='zh';
  let customStream=null;
  if(saved!==null) {
    const parsed=JSON.parse(saved);
    channel=parsed.channel;
    if(!channels.has(channel))throw Error('Invalid channel.json');
    if(channel==='custom') {
      customStream=validateCustomStream(parsed.customStream);
      if(!customStream)throw Error('Invalid channel.json customStream');
    } else if(parsed.customStream) {
      customStream=validateCustomStream(parsed.customStream);
    }
  }
  let secret=(process.env.ROOM_ADMIN_PASSWORD || null) ?? (await optionalFile(path.join(dataDir,'admin-password')))?.replace(/[\r\n]+$/u,'');
  const key=randomBytes(32);
  const digest=value=>createHmac('sha256',key).update(value).digest();
  let expected=secret ? digest(secret) : null;
  // Deterministic HMAC key bound to current admin password + roomId: survives server restarts
  // and automatically revokes all persistent admin cookies if admin password rotates.
  let persistKey=secret ? createHmac('sha256',Buffer.from(secret,'utf8')).update('cinema/admin-persist/v1/'+roomId).digest() : null;
  const adminCookieName='cinema_admin_'+(roomId || 'room');
  const signPersist=payload=>createHmac('sha256',persistKey).update(payload).digest();
  const adminAttempts=new Map();
  let total={count:0,until:0};
  let writes=Promise.resolve();
  let adminPasswordWrites=Promise.resolve();

  function setSecret(nextSecret) {
    secret=nextSecret || null;
    expected=secret ? digest(secret) : null;
    persistKey=secret ? createHmac('sha256',Buffer.from(secret,'utf8')).update('cinema/admin-persist/v1/'+roomId).digest() : null;
  }
  function verifyPassword(candidate) {
    return Boolean(expected && typeof candidate==='string' && timingSafeEqual(expected,digest(candidate)));
  }
  async function updateAdminPassword(nextSecret) {
    if(typeof nextSecret!=='string' || nextSecret.length<6 || Buffer.byteLength(nextSecret)>256) {
      throw Error('invalid_admin_password');
    }
    const job=adminPasswordWrites.then(async()=>{
      const prevPersistKey=persistKey;
      const adminFile=path.join(dataDir,'admin-password');
      const temp=adminFile+'.'+randomUUID()+'.tmp';
      try {
        await writeFile(temp,nextSecret+'\n',{flag:'wx',mode:0o600});
        await rename(temp,adminFile);
      } catch(err) {
        await unlink(temp).catch(()=>{});
        throw err;
      }
      setSecret(nextSecret);
      if(onAdminPasswordChange) await onAdminPasswordChange(prevPersistKey,persistKey);
      return true;
    });
    adminPasswordWrites=job.catch(()=>{});
    return await job;
  }

  function issueAdminCookie(req,voiceKey,now) {
    const payload=Buffer.from(JSON.stringify([voiceKey,now+persistSeconds*1000,randomUUID()])).toString('base64url');
    const token=payload+'.'+signPersist(payload).toString('base64url');
    return formatAdminCookie(req,token,persistSeconds);
  }
  function formatAdminCookie(req,value,lifetime) {
    const secure=isSecureRequest(req,resolvePublicOrigin());
    return adminCookieName+'='+value+'; Path=/api/admin/; HttpOnly; SameSite=Strict; Max-Age='+lifetime+(secure?'; Secure':'');
  }
  function hasValidAdminCookie(req,user) {
    if(!persistKey || !user?.voiceKey)return false;
    const prefix=adminCookieName+'=';
    const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(prefix))?.slice(prefix.length);
    if(!token || token.length>700)return false;
    const parts=token.split('.');
    if(parts.length!==2 || !/^[A-Za-z0-9_-]{43}$/.test(parts[1]))return false;
    const mac=Buffer.from(parts[1],'base64url');
    if(!timingSafeEqual(mac,signPersist(parts[0])))return false;
    try {
      const [voiceKey,expires]=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
      return voiceKey===user.voiceKey && expires>Date.now();
    } catch {return false;}
  }
  function isAdmin(req,user) {
    if(!expected || !user)return false;
    return user.adminUntil>Date.now() || hasValidAdminCookie(req,user);
  }
  function stateSnapshot(unlocked=true) {
    return {
      ok:true,
      unlocked,
      channel,
      customStream,
      capacity:getCapacity(),
      announcement:getAnnouncement(),
      members:unlocked ? listMembers() : []
    };
  }

  async function writeChannel(nextChannel,nextCustom) {
    if(!channels.has(nextChannel)) throw Error('invalid_channel');
    let resolvedCustom=null;
    if(nextChannel==='custom') {
      resolvedCustom=validateCustomStream(nextCustom);
      if(!resolvedCustom) throw Error('invalid_custom_stream');
    } else if(nextCustom!==undefined) {
      resolvedCustom=nextCustom;
    } else {
      resolvedCustom=customStream;
    }
    const sameChannel=nextChannel===channel;
    const sameCustom=JSON.stringify(resolvedCustom)===JSON.stringify(customStream);
    if(sameChannel && sameCustom) return {ok:true,channel,customStream};
    const payload=resolvedCustom ? {channel:nextChannel,customStream:resolvedCustom} : {channel:nextChannel};
    const temp=filename+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temp,JSON.stringify(payload),{flag:'wx',mode:0o600});
      await rename(temp,filename);
    } catch {
      await unlink(temp).catch(()=>{});
      return null;
    }
    channel=nextChannel;
    customStream=resolvedCustom;
    broadcast({type:'channel',channel,customStream});
    return {ok:true,channel,customStream};
  }
  async function commit(req,user,nextChannel,nextCustom) {
    if(session(req)!==user || !isAdmin(req,user))return 403;
    const res=await writeChannel(nextChannel,nextCustom);
    return res ? 200 : 503;
  }
  async function setChannelDirect(nextChannel,nextCustom) {
    const job=writes.then(()=>writeChannel(nextChannel,nextCustom));
    writes=job.catch(()=>{});
    const res=await job;
    if(!res) throw Error('channel_save_failed');
    return res;
  }

  const adminRoutes=new Set([
    '/api/admin/channel','/api/admin/unlock','/api/admin/lock',
    '/api/admin/kick','/api/admin/mute','/api/admin/announce','/api/admin/password','/api/admin/capacity'
  ]);

  async function route(req,res,route) {
    if(route==='/api/admin/status') {
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      const unlocked=isAdmin(req,user);
      if(unlocked) user.adminUntil=Math.min(user.until,Date.now()+grantMs);
      return reply(res,200,stateSnapshot(unlocked));
    }
    if(!adminRoutes.has(route))
      return reply(res,404,{error:'not_found'});
    if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
    if(!originOK(req,true))return reply(res,403,{error:'invalid_origin'});
    const user=session(req);
    if(!user)return reply(res,401,{error:'login_required'});
    if(route==='/api/admin/lock') {
      delete user.adminUntil;
      res.setHeader('Set-Cookie',formatAdminCookie(req,'',0));
      return reply(res,200,{ok:true});
    }
    if(!/^application\/json\b/i.test(req.headers['content-type']||''))
      return reply(res,415,{error:'invalid_content_type'});
    if(route==='/api/admin/unlock') {
      if(!expected)return reply(res,503,{error:'admin_unavailable'});
      const ip=getClientIp(req);
      const now=Date.now();
      if(!adminAttempts.has(ip) && adminAttempts.size>=1024) {
        for(const [k,v] of adminAttempts) if(v.until<=now) adminAttempts.delete(k);
        if(adminAttempts.size>=1024) return reply(res,429,{error:'rate_limited'});
      }
      let entry=adminAttempts.get(ip);
      if(!entry || entry.until<=now) {
        entry={count:0,until:now+60000};
        adminAttempts.set(ip,entry);
      }
      if(total.until<=now)total={count:0,until:now+60000};
      if(entry.count>=6 || total.count>=60)return reply(res,429,{error:'rate_limited'});
      const data=await body(req);
      if(session(req)!==user)return reply(res,401,{error:'login_required'});
      if(typeof data?.password!=='string' || !timingSafeEqual(expected,digest(data.password))) {
        entry.count++;total.count++;
        return reply(res,401,{error:'invalid_admin_password'});
      }
      adminAttempts.delete(ip);
      user.adminUntil=Math.min(user.until,now+grantMs);
      if(persistKey && user.voiceKey) res.setHeader('Set-Cookie',issueAdminCookie(req,user.voiceKey,now));
      return reply(res,200,stateSnapshot(true));
    }
    if(!isAdmin(req,user))return reply(res,403,{error:'admin_required'});
    const data=await body(req);
    if(route==='/api/admin/channel') {
      if(!channels.has(data?.channel))return reply(res,400,{error:'invalid_channel'});
      let nextCustom=null;
      if(data.channel==='custom') {
        nextCustom=validateCustomStream(data.customStream);
        if(!nextCustom)return reply(res,400,{error:'invalid_custom_stream'});
      }
      const job=writes.then(()=>commit(req,user,data.channel,nextCustom));
      writes=job.catch(()=>{});
      const code=await job;
      if(code===403)return reply(res,403,{error:'admin_required'});
      if(code!==200)return reply(res,503,{error:'channel_save_failed'});
      return reply(res,200,{ok:true,channel,customStream});
    }
    if(route==='/api/admin/kick') {
      if(!kickMember || typeof data?.memberId!=='string' || !data.memberId)return reply(res,400,{error:'invalid_member'});
      const result=kickMember(data.memberId,user);
      if(!result?.ok)return reply(res,result?.status || 400,{error:result?.error || 'kick_failed'});
      return reply(res,200,{ok:true,members:listMembers()});
    }
    if(route==='/api/admin/mute') {
      const muted=data?.muted!==false;
      if(data?.all===true) {
        if(!muteAll)return reply(res,501,{error:'mute_unavailable'});
        muteAll(muted,user);
        return reply(res,200,{ok:true,members:listMembers()});
      }
      if(!muteMember || typeof data?.memberId!=='string' || !data.memberId)return reply(res,400,{error:'invalid_member'});
      const result=muteMember(data.memberId,muted,user);
      if(!result?.ok)return reply(res,result?.status || 400,{error:result?.error || 'mute_failed'});
      return reply(res,200,{ok:true,members:listMembers()});
    }
    if(route==='/api/admin/announce') {
      if(!setAnnouncement || typeof data?.text!=='string')return reply(res,400,{error:'invalid_announcement'});
      const normalized=data.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
      if(Array.from(normalized).length>120)return reply(res,400,{error:'announcement_too_long'});
      const announcement=setAnnouncement(normalized,user.name);
      return reply(res,200,{ok:true,announcement});
    }
    if(route==='/api/admin/capacity') {
      const n=Number(data?.capacity);
      if(!setCapacity || !Number.isInteger(n) || n<1 || n>50)return reply(res,400,{error:'invalid_capacity'});
      try {
        await setCapacity(n);
      } catch {
        return reply(res,503,{error:'capacity_save_failed'});
      }
      return reply(res,200,{ok:true,capacity:getCapacity()});
    }
    if(route==='/api/admin/password') {
      if(!updateRoomPassword || typeof data?.password!=='string')return reply(res,400,{error:'invalid_password'});
      const bytes=Buffer.byteLength(data.password);
      if(data.password.length<8 || bytes>256)return reply(res,400,{error:'invalid_password'});
      try {
        await updateRoomPassword(data.password);
      } catch {
        return reply(res,503,{error:'password_save_failed'});
      }
      return reply(res,200,{ok:true});
    }
  }
  return {
    route,
    managed:Boolean(expected),
    verifyPassword,
    updateAdminPassword,
    setChannelDirect,
    getPersistKey:()=>persistKey,
    get channel(){return channel;},
    get customStream(){return customStream;}
  };
}
