import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile,mkdir,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {WebSocket} from 'ws';

test('admin changes reach every session and persist over reconnects, write failures and restart',{timeout:16000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'guansai-admin-test-'));
  const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port, roomId='98765437', pw='room-demo-test', adminPw=' admin-demo-secret ';
  let child;const sockets=[];
  async function start() {
    const env={...process.env,ROOM_PORT:String(port),ROOM_DATA_DIR:dir,ROOM_PUBLIC_URL:'',ROOM_ID:roomId,ROOM_PASSWORD:pw};
    delete env.ROOM_ADMIN_PASSWORD;
    child=spawn(process.execPath,[fileURLToPath(new URL('./room.mjs',import.meta.url))],{env,windowsHide:true});
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('room failed to start');})]);
  }
  async function stop(){if(child?.exitCode===null&&child.signalCode===null){const end=once(child,'exit');child.kill();await end;}}
  t.after(async()=>{for(const ws of sockets)ws.terminate();await stop();await rm(dir,{recursive:true,force:true});});
  const post=(route,data,cookie='',from=origin)=>fetch(origin+'/api/'+route,{method:'POST',headers:{
    'content-type':'application/json',cookie,...(from?{origin:from}:{})},body:JSON.stringify(data)});
  async function login(name, viewerId = '11111111-1111-4111-8111-111111111111') {
    const res=await post('login',{name,password:pw,roomId,viewerId});assert.equal(res.status,200);
    return res.headers.getSetCookie()[0].split(';')[0];
  }
  const channel=async()=>(await (await fetch(origin+'/api/room')).json()).channel;
  function connect(cookie) {
    const ws=new WebSocket(origin.replace('http','ws')+'/ws',{headers:{cookie,origin}});
    sockets.push(ws);
    const events=once(ws,'message').then(([s])=>JSON.parse(s).channel);
    return {ws,welcome:events};
  }
  await start();
  let admin=await login('admin');assert.equal(await channel(),'zh');
  assert.equal((await post('admin/unlock',{password:pw},admin)).status,503);
  await stop();
  await writeFile(path.join(dir,'admin-password'),adminPw+'\r\n');
  await start();
  admin=await login('admin');const viewer=await login('viewer');
  assert.equal((await post('admin/unlock',{password:adminPw})).status,401);
  assert.equal((await post('admin/unlock',{password:adminPw},admin,'https://invalid.example')).status,403);
  assert.equal((await post('admin/unlock',{password:adminPw},admin,'')).status,403);
  assert.equal((await post('admin/unlock',{password:pw},admin)).status,401);
  const unlockRes=await post('admin/unlock',{password:adminPw},admin);
  assert.equal(unlockRes.status,200);
  const adminPersistCookie=unlockRes.headers.getSetCookie().find(c=>c.startsWith('cinema_admin_'+roomId+'='))?.split(';')[0];
  assert.ok(adminPersistCookie,'unlock must issue persistent HttpOnly admin cookie');
  assert.equal((await post('admin/channel',{channel:'huya'},viewer)).status,403);
  assert.equal((await post('admin/channel',{channel:'huya'},viewer+'; '+adminPersistCookie)).status,403);
  assert.equal((await post('admin/channel',{channel:'huya'},admin,'')).status,403);
  assert.equal((await post('admin/channel',{channel:'invalid'},admin)).status,400);
  const a=connect(admin),b=connect(viewer);assert.deepEqual(await Promise.all([a.welcome,b.welcome]),['zh','zh']);
  const takeover=await post('watch/start',{mime:'video/webm;codecs=vp8,opus'},viewer);
  assert.equal(takeover.status,409);assert.equal((await takeover.json()).error,'room_channel_managed');
  const file=path.join(dir,'channel.json');
  await mkdir(file);
  assert.equal((await post('admin/channel',{channel:'huya'},admin)).status,503);
  assert.equal(await channel(),'zh');
  await rmdir(file);
  const seen=[[],[]];
  for(const [i,c] of [a,b].entries())c.ws.on('message',raw=>{
    const m=JSON.parse(raw);if(m.type==='channel')seen[i].push(m.channel);
  });
  const changes=await Promise.all(['huya','en'].map(v=>post('admin/channel',{channel:v},admin)));
  assert.deepEqual(changes.map(r=>r.status),[200,200]);
  assert.equal((await post('admin/channel',{channel:'bili1883358196'},viewer)).status,403);
  assert.equal((await post('admin/channel',{channel:'bili1883358196'},admin)).status,200);
  const stored=JSON.parse(await readFile(file,'utf8')).channel;
  assert.equal(stored,'bili1883358196');
  const late=connect(viewer);assert.equal(await late.welcome,stored);
  assert.deepEqual(seen[0],seen[1]);assert.deepEqual([...seen[0]].sort(),['bili1883358196','en','huya']);
  assert.equal(seen[0].at(-1),stored);assert.equal(await channel(),stored);
  const lockRes=await post('admin/lock',{},admin);
  assert.equal(lockRes.status,200);
  assert.ok(lockRes.headers.getSetCookie().some(c=>c.startsWith('cinema_admin_'+roomId+'=;') && c.includes('Max-Age=0')));
  assert.equal((await post('admin/channel',{channel:'zh'},admin)).status,403);
  for(let i=0;i<6;i++)assert.equal((await post('admin/unlock',{password:'wrong'},viewer)).status,401);
  assert.equal((await post('admin/unlock',{password:adminPw},viewer)).status,429);
  await login('fresh viewer');
  await stop();await start();assert.equal(await channel(),stored);
  assert.equal((await post('admin/channel',{channel:'zh'},admin)).status,401);
  // Same account + browser after server restart retains admin via persistent HMAC cookie without re-entering password!
  const relogAdmin=await login('admin');
  const statusRes=await fetch(origin+'/api/admin/status',{headers:{cookie:relogAdmin+'; '+adminPersistCookie}});
  assert.equal(statusRes.status,200);
  assert.equal((await statusRes.json()).unlocked,true);
  assert.equal((await post('admin/channel',{channel:'huya'},relogAdmin+'; '+adminPersistCookie)).status,200);
  assert.equal((await post('admin/channel',{channel:stored},relogAdmin+'; '+adminPersistCookie)).status,200);
  const fresh=await login('fresh');assert.equal(await connect(fresh).welcome,stored);
});
