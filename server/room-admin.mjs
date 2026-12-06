import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFile,rename,unlink,writeFile} from 'node:fs/promises';
import path from 'node:path';

const channels=new Set(['zh','en','huya','bili1883358196']);
const grantMs=10*60_000;
const persistSeconds=180*86400;

async function optionalFile(filename) {
  try {return await readFile(filename,'utf8');}
  catch(error) {if(error.code==='ENOENT')return null;throw error;}
}

export async function createRoomAdmin({dataDir,roomId='',publicOrigin='',session,originOK,body,reply,broadcast}) {
  const filename=path.join(dataDir,'channel.json');
  const saved=await optionalFile(filename);
  let channel=saved===null ? 'zh' : JSON.parse(saved).channel;
  if(!channels.has(channel))throw Error('Invalid channel.json');
  const secret=process.env.ROOM_ADMIN_PASSWORD ?? (await optionalFile(path.join(dataDir,'admin-password')))?.replace(/[\r\n]+$/u,'');
  const key=randomBytes(32);
  const digest=value=>createHmac('sha256',key).update(value).digest();
  const expected=secret ? digest(secret) : null;
  // Deterministic HMAC key bound to current admin password + roomId: survives server restarts
  // and automatically revokes all persistent admin cookies if admin password rotates.
  const persistKey=secret ? createHmac('sha256',Buffer.from(secret,'utf8')).update('cinema/admin-persist/v1/'+roomId).digest() : null;
  const adminCookieName='cinema_admin_'+(roomId || 'room');
  const signPersist=payload=>createHmac('sha256',persistKey).update(payload).digest();
  let total={count:0,until:0};
  let writes=Promise.resolve();

  function issueAdminCookie(req,voiceKey,now) {
    const payload=Buffer.from(JSON.stringify([voiceKey,now+persistSeconds*1000,randomUUID()])).toString('base64url');
    const token=payload+'.'+signPersist(payload).toString('base64url');
    return formatAdminCookie(req,token,persistSeconds);
  }
  function formatAdminCookie(req,value,lifetime) {
    const secure=publicOrigin && (req.headers.origin===publicOrigin || req.headers.host===new URL(publicOrigin).host);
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

  async function commit(req,user,next) {
    if(session(req)!==user || !isAdmin(req,user))return 403;
    if(next===channel)return 200;
    const temp=filename+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(temp,JSON.stringify({channel:next}),{flag:'wx',mode:0o600});
      await rename(temp,filename);
    } catch {
      await unlink(temp).catch(()=>{});
      return 503;
    }
    channel=next;
    broadcast({type:'channel',channel});
    return 200;
  }

  async function route(req,res,route) {
    if(route==='/api/admin/status') {
      if(req.method!=='GET')return reply(res,405,{error:'method_not_allowed'});
      const user=session(req);
      if(!user)return reply(res,401,{error:'login_required'});
      const unlocked=isAdmin(req,user);
      if(unlocked) user.adminUntil=Math.min(user.until,Date.now()+grantMs);
      return reply(res,200,{ok:true,unlocked,channel});
    }
    if(!['/api/admin/channel','/api/admin/unlock','/api/admin/lock'].includes(route))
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
      const data=await body(req);
      if(session(req)!==user)return reply(res,401,{error:'login_required'});
      const now=Date.now();
      if(!user.adminAttempts || user.adminAttempts.until<=now)
        user.adminAttempts={count:0,until:now+60000};
      if(total.until<=now)total={count:0,until:now+60000};
      if(user.adminAttempts.count>=6 || total.count>=60)return reply(res,429,{error:'rate_limited'});
      if(typeof data?.password!=='string' || !timingSafeEqual(expected,digest(data.password))) {
        user.adminAttempts.count++;total.count++;
        return reply(res,401,{error:'invalid_admin_password'});
      }
      delete user.adminAttempts;
      user.adminUntil=Math.min(user.until,now+grantMs);
      if(persistKey && user.voiceKey) res.setHeader('Set-Cookie',issueAdminCookie(req,user.voiceKey,now));
      return reply(res,200,{ok:true,channel});
    }
    if(!isAdmin(req,user))return reply(res,403,{error:'admin_required'});
    const data=await body(req);
    if(!channels.has(data?.channel))return reply(res,400,{error:'invalid_channel'});
    const job=writes.then(()=>commit(req,user,data.channel));
    writes=job.catch(()=>{});
    const code=await job;
    if(code===403)return reply(res,403,{error:'admin_required'});
    if(code!==200)return reply(res,503,{error:'channel_save_failed'});
    return reply(res,200,{ok:true,channel:data.channel});
  }
  return {route,managed:Boolean(expected),get channel(){return channel;}};
}
