import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFile,rename,unlink,writeFile} from 'node:fs/promises';
import path from 'node:path';

const channels=new Set(['zh','en','huya','bili1883358196']);
const grantMs=10*60_000;

async function optionalFile(filename) {
  try {return await readFile(filename,'utf8');}
  catch(error) {if(error.code==='ENOENT')return null;throw error;}
}

export async function createRoomAdmin({dataDir,session,originOK,body,reply,broadcast}) {
  const filename=path.join(dataDir,'channel.json');
  const saved=await optionalFile(filename);
  let channel=saved===null ? 'zh' : JSON.parse(saved).channel;
  if(!channels.has(channel))throw Error('Invalid channel.json');
  const secret=process.env.ROOM_ADMIN_PASSWORD ?? (await optionalFile(path.join(dataDir,'admin-password')))?.replace(/[\r\n]+$/u,'');
  const key=randomBytes(32);
  const digest=value=>createHmac('sha256',key).update(value).digest();
  const expected=secret ? digest(secret) : null;
  let total={count:0,until:0};
  let writes=Promise.resolve();

  async function commit(req,user,next) {
    if(session(req)!==user || !(user.adminUntil>Date.now()))return 403;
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
    if(!['/api/admin/channel','/api/admin/unlock','/api/admin/lock'].includes(route))
      return reply(res,404,{error:'not_found'});
    if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
    if(!originOK(req,true))return reply(res,403,{error:'invalid_origin'});
    const user=session(req);
    if(!user)return reply(res,401,{error:'login_required'});
    if(route==='/api/admin/lock') {
      delete user.adminUntil;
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
      return reply(res,200,{ok:true});
    }
    if(!(user.adminUntil>Date.now()))return reply(res,403,{error:'admin_required'});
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
