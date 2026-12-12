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
import {validateCustomStream} from './room-admin.mjs';

test('validateCustomStream blocks javascript: URLs and credentialed URLs (C1)', () => {
  assert.equal(validateCustomStream({type:'iframe',url:'javascript://localhost/%0aalert(1)'}),null);
  assert.equal(validateCustomStream({type:'iframe',url:'data://localhost/text/html,hi'}),null);
  assert.equal(validateCustomStream({type:'hls',url:'https://user:pass@cdn.example.com/live.m3u8'}),null);
  assert.equal(validateCustomStream({type:'iframe',url:'https://player.example.com/embed'})?.url,'https://player.example.com/embed');
  assert.equal(validateCustomStream({type:'hls',url:'http://127.0.0.1:8080/live.m3u8'})?.url,'http://127.0.0.1:8080/live.m3u8');
});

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
  // S12: logging into a fresh session from the same IP does NOT reset admin unlock rate limit
  const freshViewerCookie=await login('fresh viewer');
  assert.equal((await post('admin/unlock',{password:adminPw},freshViewerCookie)).status,429);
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

test('admin custom stream, member moderation, announcement, capacity, and password update',{timeout:16000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'guansai-admin-mod-'));
  const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port, roomId='98765439', pw='room-mod-test', adminPw='mod-admin-secret';
  let child;const sockets=[];
  async function start(withEnvCapacity = true) {
    const env={...process.env,ROOM_PORT:String(port),ROOM_DATA_DIR:dir,ROOM_PUBLIC_URL:'',ROOM_ID:roomId,ROOM_PASSWORD:pw,ROOM_ADMIN_PASSWORD:adminPw};
    if(withEnvCapacity) env.ROOM_CAPACITY='16';
    else delete env.ROOM_CAPACITY;
    child=spawn(process.execPath,[fileURLToPath(new URL('./room.mjs',import.meta.url))],{env,windowsHide:true});
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('room failed to start');})]);
  }
  async function stop(){if(child?.exitCode===null&&child.signalCode===null){const end=once(child,'exit');child.kill();await end;}}
  t.after(async()=>{for(const ws of sockets)ws.terminate();await stop();await rm(dir,{recursive:true,force:true});});
  const post=(route,data,cookie='')=>fetch(origin+'/api/'+route,{method:'POST',headers:{
    'content-type':'application/json',cookie,origin},body:JSON.stringify(data)});
  async function login(name, password=pw, viewerId='22222222-2222-4222-8222-222222222222') {
    const res=await post('login',{name,password,roomId,viewerId});
    return {status:res.status,cookie:res.headers.getSetCookie()[0]?.split(';')[0] || ''};
  }
  function connect(cookie) {
    const ws=new WebSocket(origin.replace('http','ws')+'/ws',{headers:{cookie,origin}});
    sockets.push(ws);
    const messages=[];
    const listeners=[];
    ws.on('message',(raw,isBinary)=>{
      const parsed=isBinary ? {binary:true,data:Buffer.from(raw)} : JSON.parse(raw);
      messages.push(parsed);
      for(const fn of listeners.splice(0)) fn(parsed);
    });
    const nextMsg=(pred,ms=4000)=>new Promise((resolve,reject)=>{
      const idx=messages.findIndex(pred);
      if(idx!==-1) return resolve(messages[idx]);
      const timer=setTimeout(()=>reject(Error('Timed out waiting for WS message')),ms);
      const wait=()=>{
        listeners.push(msg=>{
          if(pred(msg)){clearTimeout(timer);resolve(msg);}
          else wait();
        });
      };
      wait();
    });
    return {ws,messages,nextMsg};
  }

  await start();
  const roomInit=await (await fetch(origin+'/api/room')).json();
  assert.equal(roomInit.capacity,16);

  const aRes=await login('host',''+pw,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const vRes=await login('guest',''+pw,'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  assert.equal(aRes.status,200);assert.equal(vRes.status,200);
  const adminCookie=aRes.cookie, guestCookie=vRes.cookie;

  assert.equal((await post('admin/unlock',{password:adminPw},adminCookie)).status,200);
  const hostWs=connect(adminCookie);
  const hostWs2=connect(adminCookie);
  const guestWs=connect(guestCookie);
  const guestWs2=connect(guestCookie);
  const [hostWelcome,hostWelcome2,guestWelcome,guestWelcome2]=await Promise.all([
    hostWs.nextMsg(m=>m.type==='welcome'),
    hostWs2.nextMsg(m=>m.type==='welcome'),
    guestWs.nextMsg(m=>m.type==='welcome'),
    guestWs2.nextMsg(m=>m.type==='welcome')
  ]);
  const hostId=hostWelcome.selfId, guestId=guestWelcome.selfId;

  // Custom stream validation + HLS/Bili switch + restart persistence
  assert.equal((await post('admin/channel',{channel:'custom',customStream:{type:'hls',url:'ftp://invalid.example/live.m3u8'}},adminCookie)).status,400);
  const customRes=await post('admin/channel',{channel:'custom',customStream:{type:'hls',url:'https://cdn.example.com/live/main.m3u8',label:'好友流'}},adminCookie);
  assert.equal(customRes.status,200);
  const customBody=await customRes.json();
  assert.equal(customBody.channel,'custom');
  assert.equal(customBody.customStream.url,'https://cdn.example.com/live/main.m3u8');
  const chEvent=await guestWs.nextMsg(m=>m.type==='channel' && m.channel==='custom');
  assert.equal(chEvent.customStream.label,'好友流');

  const biliRes=await post('admin/channel',{channel:'custom',customStream:{type:'bili',url:'https://live.bilibili.com/21622811?live_from=82002',label:'B站自选'}},adminCookie);
  assert.equal(biliRes.status,200);
  assert.equal((await biliRes.json()).customStream.url,'21622811');

  // Announcement broadcast & late-joiner welcome snapshot
  assert.equal((await post('admin/announce',{text:'今晚 8 点准时发车'},adminCookie)).status,200);
  const ann=await guestWs.nextMsg(m=>m.type==='announcement' && m.announcement?.text==='今晚 8 点准时发车');
  assert.equal(ann.announcement.from,'host');

  // Mute + PCM relay blocking
  hostWs.ws.send(JSON.stringify({type:'voice-fallback',to:guestId,enabled:true}));
  await guestWs.nextMsg(m=>m.type==='voice-fallback' && m.from===hostId && m.enabled===true);
  const pcmPacket=Buffer.alloc(36+1280);
  pcmPacket.write(hostId.padEnd(36,' ').slice(0,36),0,36,'ascii');
  guestWs.ws.send(pcmPacket);
  const relayed=await hostWs.nextMsg(m=>m.binary);
  assert.equal(relayed.data.length,36+1280);

  assert.equal((await post('admin/mute',{memberId:guestId,muted:true},adminCookie)).status,200);
  await Promise.all([
    guestWs.nextMsg(m=>m.type==='admin-mute' && m.muted===true),
    guestWs2.nextMsg(m=>m.type==='admin-mute' && m.muted===true)
  ]);
  const binaryBefore=hostWs.messages.filter(m=>m.binary).length;
  guestWs.ws.send(pcmPacket);
  guestWs.ws.send(Buffer.concat([Buffer.from(guestWelcome.pcmFanoutId),pcmPacket.subarray(36)]));
  await new Promise(r=>setTimeout(r,120));
  assert.equal(hostWs.messages.filter(m=>m.binary).length,binaryBefore);

  assert.equal((await post('admin/mute',{all:true,muted:false},adminCookie)).status,200);
  await Promise.all([
    guestWs.nextMsg(m=>m.type==='admin-mute' && m.muted===false),
    guestWs2.nextMsg(m=>m.type==='admin-mute' && m.muted===false)
  ]);

  // S8: Kick self rejected across tabs; kick guest closes ALL tabs of guest's group with 4002 + revokes session
  assert.equal((await post('admin/kick',{memberId:hostId},adminCookie)).status,400);
  assert.equal((await post('admin/kick',{memberId:hostWelcome2.selfId},adminCookie)).status,400);
  const kickedClose1=once(guestWs.ws,'close');
  const kickedClose2=once(guestWs2.ws,'close');
  assert.equal((await post('admin/kick',{memberId:guestId},adminCookie)).status,200);
  const [[closeCode1],[closeCode2]]=await Promise.all([kickedClose1,kickedClose2]);
  assert.equal(closeCode1,4002);
  assert.equal(closeCode2,4002);
  assert.equal((await fetch(origin+'/api/admin/status',{headers:{cookie:guestCookie}})).status,401);

  // Capacity update (S16: persisted to room.json)
  assert.equal((await post('admin/capacity',{capacity:0},adminCookie)).status,400);
  assert.equal((await post('admin/capacity',{capacity:51},adminCookie)).status,400);
  assert.equal((await post('admin/capacity',{capacity:32},adminCookie)).status,200);
  assert.equal((await (await fetch(origin+'/api/room')).json()).capacity,32);

  // Clear announcement & check password rotation
  assert.equal((await post('admin/announce',{text:''},adminCookie)).status,200);
  assert.equal((await post('admin/password',{password:'short'},adminCookie)).status,400);
  assert.equal((await post('admin/password',{password:'new-room-pass-2026'},adminCookie)).status,200);
  assert.equal((await login('after-old',pw)).status,401);
  assert.equal((await login('after-new','new-room-pass-2026')).status,200);

  // Restart without ROOM_CAPACITY env preserves custom bili stream, persisted capacity (32), & new password
  await stop();await start(false);
  const afterRestart=await (await fetch(origin+'/api/room')).json();
  assert.equal(afterRestart.channel,'custom');
  assert.equal(afterRestart.capacity,32);
  assert.equal(afterRestart.customStream.url,'21622811');
  assert.equal((await login('after-restart','new-room-pass-2026')).status,200);
});
