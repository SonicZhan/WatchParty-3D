import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import net from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {WebSocket} from 'ws';

test('room admissions, arbitration, RTC, departure and restart', {timeout:18000}, async t=>{
  const portProbe=net.createServer();portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening');
  const port=portProbe.address().port;await new Promise(r=>portProbe.close(r));
  const data=await mkdtemp(path.join(tmpdir(),'cinema-room-test-'));
  const origin='http://127.0.0.1:'+port, id='98765432',pw='test-room-only-SV8';
  const script=fileURLToPath(new URL('./room.mjs',import.meta.url));
  let child;const open=[];
  async function start(seconds=43200,preload=[]) {
    child=spawn(process.execPath,[...preload,script],{env:{...process.env,ROOM_DATA_DIR:data,ROOM_PORT:String(port),
      ROOM_SESSION_SECONDS:String(seconds),ROOM_PASSWORD:pw,ROOM_ID:id,ROOM_PUBLIC_URL:'',ROOM_TURN_URLS:'turn:relay.invalid:3478',ROOM_TURN_SECRET:'test-only'}});
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('server exited');})]);
  }
  async function stop(){if(child?.exitCode===null){const done=once(child,'exit');child.kill();await done;}}
  t.after(async()=>{for(const ws of open)ws.terminate();await stop();await rm(data,{recursive:true,force:true});});
  await start();
  const login=(password,name='actor',hideIP)=>fetch(origin+'/api/login',{method:'POST',headers:{'content-type':'application/json',origin},
    body:JSON.stringify({roomId:id,name,password,team:'NAVI',avatarColor:'#AC6223',hideIP})});
  const rememberLogin=(password,rememberCookie='',roomId=id,requestOrigin=origin)=>fetch(origin+'/api/login',{
    method:'POST',headers:{origin:requestOrigin,'content-type':'application/json',cookie:rememberCookie},
    body:JSON.stringify({roomId,name:'device viewer',password,remember:true})});
  const rememberedResponse=await rememberLogin(pw);
  const rememberHeader=rememberedResponse.headers.getSetCookie().find(c=>c.startsWith('cinema_remember_'));
  assert.match(rememberHeader,/Path=\/api\/; HttpOnly; SameSite=Strict; Max-Age=15552000/);
  const rememberedCookie=rememberHeader.split(';')[0];
  const savedInfo=async cookie=>(await (await fetch(origin+'/api/room',{headers:{cookie}})).json());
  assert.equal((await savedInfo(rememberedCookie)).rememberedName,'device viewer');
  assert.equal((await savedInfo(rememberedCookie)).authenticated,false);
  assert.equal((await rememberLogin('',rememberedCookie)).status,200);
  assert.equal((await rememberLogin('incorrect',rememberedCookie)).status,401);
  assert.equal((await rememberLogin('',rememberedCookie,'87654321')).status,401);
  assert.equal((await rememberLogin('',rememberedCookie,id,'https://example.invalid')).status,403);
  assert.equal((await rememberLogin('',rememberedCookie+'x')).status,401);
  const forgotten=await fetch(origin+'/api/forget-login',{method:'POST',headers:{origin,cookie:rememberedCookie}});
  assert.match(forgotten.headers.get('set-cookie'),/cinema_remember_98765432=; Path=\/api\/;.*Max-Age=0/);
  assert.equal((await rememberLogin('')).status,401);
  assert.equal((await login('incorrect')).status,401);
  assert.equal((await fetch(origin+'/server/room.mjs')).status,404);
  assert.equal((await fetch(origin+'/movement.js')).status,200);
  const compressedThree = await fetch(origin+'/vendor/three.min.js', { headers: { 'accept-encoding': 'br, gzip' } });
  assert.equal(compressedThree.status,200);
  assert.ok(['br','gzip'].includes(compressedThree.headers.get('content-encoding')));
  await compressedThree.arrayBuffer();
  await t.test('static validators respect variants, room paths, CSP and no-store routes',async()=>{
    const file=origin+'/r/'+id+'/huya-source.html';
    const br=await fetch(file,{headers:{'accept-encoding':'br'}});
    const tag=br.headers.get('etag');
    assert.match(tag,/^W\/"[^"]+"$/);
    assert.equal(br.headers.get('content-encoding'),'br');
    assert.equal(await br.text(),await readFile(new URL('../huya-source.html',import.meta.url),'utf8'));
    const request=(coding,validator=tag,method='GET')=>fetch(file,{method,
      headers:{'accept-encoding':coding,'if-none-match':validator}});
    const unchanged=await request('br','"older", '+tag.slice(2));
    assert.equal(unchanged.status,304);
    assert.equal(unchanged.headers.get('etag'),tag);
    assert.equal(unchanged.headers.get('vary'),'Accept-Encoding');
    assert.equal(unchanged.headers.get('cache-control'),'no-cache');
    assert.match(unchanged.headers.get('content-security-policy'),/worker-src 'self' blob:/);
    assert.equal((await unchanged.arrayBuffer()).byteLength,0);
    assert.equal((await request('br','*','HEAD')).status,304);
    const gzip=await request('br;q=0, gzip');
    assert.equal(gzip.status,200);
    assert.equal(gzip.headers.get('content-encoding'),'gzip');
    assert.notEqual(gzip.headers.get('etag'),tag);
    assert.equal(await gzip.text(),await readFile(new URL('../huya-source.html',import.meta.url),'utf8'));
    const plain=await request('identity',tag,'HEAD');
    assert.equal(plain.status,200);
    assert.equal(plain.headers.get('content-encoding'),null);
    assert.equal(plain.headers.get('vary'),'Accept-Encoding');
    assert.notEqual(plain.headers.get('etag'),tag);
    for(const endpoint of ['/api/room','/setup']){
      const res=await fetch(origin+endpoint,{headers:{'if-none-match':'*'}});
      assert.equal(res.status,200);
      assert.equal(res.headers.get('cache-control'),'no-store');
      assert.equal(res.headers.get('etag'),null);
      await res.arrayBuffer();
    }
  });
  assert.equal((await fetch(origin+'/vendor/flv-1.6.2.min.js')).status,200);
  const publicLogin=await login(pw);
  assert.equal((await publicLogin.json()).hideIP,false);
  assert.equal((await (await login(pw,'string preference','true')).json()).hideIP,false);
  let cookie=publicLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await fetch(origin+'/api/room',{headers:{cookie}})).json()).authenticated,true);
  function next(ws,match){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.off('message',handler);reject(Error('missing WebSocket event'));},2500);
      function handler(raw,isBinary){if(isBinary)return;const event=JSON.parse(raw);if(match(event)){clearTimeout(timer);ws.off('message',handler);resolve(event);}}
      ws.on('message',handler);
    });
  }
  async function client(sessionCookie=cookie){
    const ws=new WebSocket(origin.replace('http','ws')+'/ws',{headers:{cookie:sessionCookie,origin}});open.push(ws);
    const hello=await next(ws,e=>e.type==='welcome');
    return {ws,id:hello.selfId,hello};
  }
  const a=await client();
  a.ws.send(JSON.stringify({type:'voice-presence',open:true}));
  await wait(80);
  const change=spawnSync(process.execPath,[script,'--set-show','冬季总决赛','017'],{env:{...process.env,ROOM_DATA_DIR:data},encoding:'utf8'});
  assert.equal(change.status,0,change.stderr);
  const b=await client();
  assert.equal(b.hello.peers.find(p=>p.id===a.id).micOpen,true);
  const micClosed=next(b.ws,e=>e.type==='voice-presence' && e.id===a.id);
  a.ws.send(JSON.stringify({type:'voice-presence',open:false}));
  assert.equal((await micClosed).open,false);
  const micOpened=next(b.ws,e=>e.type==='voice-presence' && e.id===a.id);
  a.ws.send(JSON.stringify({type:'voice-presence',open:true}));
  assert.equal((await micOpened).open,true);
  assert.notEqual(a.hello.ticket.seat,b.hello.ticket.seat);
  assert.equal(a.hello.ticket.showNumber,'001');
  assert.equal(b.hello.ticket.showName,'冬季总决赛');
  assert.equal(b.hello.ticket.showNumber,'017');
  assert.equal(a.hello.ticket.username,'actor');
  assert.equal(a.hello.ticket.team,'NAVI');
  assert.match(a.hello.ticket.date,/^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(a.hello.ticket.id,b.hello.ticket.id);
  const own=b.hello.peers.find(p=>p.id===b.id);
  assert.equal(own.avatarColor,'#ac6223');
  assert.deepEqual(b.hello.peers.find(p=>p.id===a.id).ticket,a.hello.ticket);
  assert.equal(own.seat,b.hello.ticket.seat);
  assert.equal(own.state.seated,1);
  assert.equal(own.state.heldTicket,1);
  assert.equal(own.state.ticketShow,0);
  assert.equal(own.state.ticketInspect,0);
  assert.equal((await fetch(origin+'/server/.local/show.json')).status,404);
  const clockReport=(peerId,seconds,cookieHeader=cookie)=>fetch(origin+'/api/programme/clock',{method:'POST',
    headers:{origin,'content-type':'application/json',cookie:cookieHeader},body:JSON.stringify({
      peerId,run:'programme-watch-01',videoId:'testwatch01',seconds})});
  assert.equal((await clockReport(a.id,630,'')).status,401);
  assert.equal((await clockReport('unknown',630)).status,403);
  const clockA=await (await clockReport(a.id,630)).json();
  const clockB=await (await clockReport(b.id,698)).json();
  assert.equal(clockA.seconds,624);assert.ok(clockB.seconds>=624 && clockB.seconds<625);
  assert.equal(clockB.watchers,2);
  assert.equal(b.hello.peers.length,2);
  assert.match(b.hello.peers.find(p=>p.id===a.id).voiceKey,/^[a-f0-9]{32}$/);
  for (const asset of ['gear-model.js','assets/gear/top-hat.json','assets/gear/sunglasses.json','assets/jerseys/spirit.webp']) {
    assert.equal((await fetch(origin+'/'+asset)).status,200);
  }
  const loadout={head:'red-hat',face:'sunglasses',body:'team-jersey'};
  const equipped=next(b.ws,e=>e.type==='gear' && e.id===a.id);
  a.ws.send(JSON.stringify({type:'gear',gear:loadout}));
  assert.deepEqual((await equipped).gear,loadout);
  const support=next(b.ws,e=>e.type==='support' && e.id===a.id);
  const tinted=next(b.ws,e=>e.type==='avatar-color' && e.id===a.id);
  a.ws.send(JSON.stringify({type:'avatar-color',color:'#E14A87'}));
  assert.equal((await tinted).color,'#e14a87');
  a.ws.send(JSON.stringify({type:'gear',gear:{head:'sunglasses',face:'red-hat'}}));
  a.ws.send(JSON.stringify({type:'support',team:'FURIA'}));
  assert.equal((await support).team,'FURIA');
  const stand=next(b.ws,e=>e.type==='seat' && e.id===b.id);
  b.ws.send(JSON.stringify({type:'seat',seat:null,requestId:'stand'}));
  assert.equal((await stand).seat,null);
  const jumping=next(a.ws,e=>e.type==='state' && e.id===b.id);
  b.ws.send(JSON.stringify({type:'state',state:{x:1,z:5,yaw:0,speed:7,jump:0.5,jumpHeight:0.808,crouch:1,heldTicket:3,ticketShow:-1,ticketInspect:0.7}}));
  const pose=(await jumping).state;
  assert.equal(pose.speed,7);
  assert.equal(pose.jumpHeight,0.808);
  assert.equal(pose.crouch,1);
  assert.equal(pose.heldTicket,1);
  assert.equal(pose.ticketShow,0);
  assert.equal(pose.ticketInspect,0.7);
  const originalSeat=a.hello.peers.find(p=>p.id===a.id).state;
  const markPoint={x:0,y:7.38,z:-2.5};
  const sendMark=(player,point)=>player.ws.send(JSON.stringify({type:'mark',point,origin:point,playerId:'spoofed'}));
  async function liveMark(player,point) {
    const received=Promise.all([a,b].map(peer=>next(peer.ws,e=>e.type==='mark' && e.mark.playerId===player.id)));
    sendMark(player,point);
    const [left,right]=await received;
    assert.deepEqual(left,right);
    return left.mark;
  }
  const marksSeen=[];
  b.ws.on('message',(raw,isBinary)=>{
    if(!isBinary) {
      const event=JSON.parse(raw);
      if(event.type==='mark') marksSeen.push(event.mark);
    }
  });
  sendMark(a,{...markPoint,x:1000});
  sendMark(a,{...markPoint,y:'7.38'});
  sendMark(a,{...markPoint,z:null});
  const firstMarks=Promise.all([a,b].map(peer=>next(peer.ws,e=>e.type==='mark')));
  const invalidNormals=[undefined,{x:0,y:0,z:0},{x:1,y:'0',z:0},{x:0,y:3,z:0}];
  for(let x=0;x<5;x++) sendMark(a,{...markPoint,x,normal:invalidNormals[x]});
  const [left,right]=await firstMarks;
  assert.deepEqual(left,right);
  const firstMark=left.mark;
  assert.equal(firstMark.playerId,a.id);
  assert.deepEqual(firstMark.point,markPoint);
  assert.equal(firstMark.origin.x,originalSeat.x);
  assert.equal(firstMark.origin.z,originalSeat.z);
  assert.equal(firstMark.remainingMs,5000);
  const target={id:a.id,part:495,local:{x:.1,y:.1,z:.2},normal:{x:0,y:0,z:1}};
  sendMark(b,{...markPoint,target:{...target,id:'missing'}});
  const remoteMark=await liveMark(b,{...markPoint,target,normal:{x:0,y:-0.6006,z:0.8008,extra:true}});
  assert.deepEqual(Object.keys(remoteMark.point.normal).sort(),['x','y','z']);
  assert.equal(remoteMark.point.normal.x,0);
  assert.ok(Math.abs(remoteMark.point.normal.y+0.6)<1e-12 && Math.abs(remoteMark.point.normal.z-0.8)<1e-12);
  assert.deepEqual(remoteMark.point.target,target);
  assert.equal(remoteMark.playerId,b.id);
  assert.equal(remoteMark.origin.x,pose.x);
  assert.equal(remoteMark.origin.z,pose.z);
  assert.ok(remoteMark.origin.y>pose.jumpHeight);
  assert.equal(marksSeen.length,5);
  const newMarks=marksSeen.slice(1,4);
  assert.deepEqual(newMarks.map(mark=>mark.point.x),[1,2,3]);
  assert.ok(newMarks.every(mark=>!Object.hasOwn(mark.point,'normal')));
  assert.equal(newMarks[2].replacesId,firstMark.id);
  const marksExpired=wait(5050);
  await wait(50);
  const lateViewer=await client();
  assert.deepEqual(lateViewer.hello.marks.map(mark=>mark.id),[...newMarks,remoteMark].map(mark=>mark.id));
  assert.deepEqual(lateViewer.hello.marks.map(mark=>mark.point),[...newMarks,remoteMark].map(mark=>mark.point));
  assert.ok(lateViewer.hello.marks.every(mark=>mark.remainingMs>0 && mark.remainingMs<5000 && mark.replacesId===null));
  const temporaryMark=await liveMark(b,{...markPoint,target:{...target,id:lateViewer.id}});
  const lateViewerLeft=next(a.ws,e=>e.type==='peer-leave' && e.id===lateViewer.id);
  lateViewer.ws.close();
  await lateViewerLeft;
  const afterLeave=await client();
  assert.ok(afterLeave.hello.marks.some(mark=>mark.id===remoteMark.id));
  assert.ok(afterLeave.hello.marks.every(mark=>mark.id!==temporaryMark.id));
  const afterLeaveClosed=next(a.ws,e=>e.type==='peer-leave' && e.id===afterLeave.id);
  afterLeave.ws.close(); await afterLeaveClosed;
  assert.ok(a.hello.iceServers[0].username.endsWith(':'+a.id));
  const watch=(route,init={})=>fetch(origin+'/api/watch/'+route,{...init,headers:{origin,cookie,...init.headers}});
  const startWatch=peerId=>watch('start',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({peerId,mime:'video/webm;codecs=vp8,opus'})});
  assert.equal((await fetch(origin+'/api/watch/status')).status,401);
  const watcher=await startWatch(a.id);assert.equal(watcher.status,201);
  const stream=await watcher.json();assert.equal((await startWatch(b.id)).status,409);
  const upload=(seq,chunk,key=stream.uploadKey)=>watch('upload?id='+stream.id+'&seq='+seq,{method:'POST',
    headers:{'content-type':'application/octet-stream','x-watch-key':key},body:chunk});
  assert.equal((await upload(0,'untrusted','abc')).status,403);
  assert.equal((await upload(5,'out-of-order')).status,409);
  const webm=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=s=96x64:r=10',
    '-f','lavfi','-i','sine=frequency=440','-t','7','-c:v','libvpx','-g','10','-c:a','libopus','-live','1','-f','webm','pipe:1']);
  if(!webm.error){
    assert.equal(webm.status,0,webm.stderr.toString());
    const bytes=webm.stdout;
    assert.equal((await upload(0,bytes)).status,200);assert.equal((await upload(0,bytes)).status,200);
    assert.equal((await upload(0,'changed')).status,409);
    const state=await (await watch('status')).json();
    assert.ok(state.ready&&state.anchors.length>=2);
    assert.equal(state.playout.serverMs,state.serverNow);
    assert.ok(state.playout.mediaMs<=state.playout.capMs && state.playout.capMs<=state.liveMs);
    const feedback=(peerId,values={})=>watch('feedback',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({id:stream.id,peerId,ready:true,hidden:false,bufferedStart:0,bufferedEnd:state.liveMs,...values})});
    assert.equal(state.playout.phase,'waiting');
    assert.equal((await feedback('unknown')).status,403);
    assert.equal((await feedback(a.id,{id:'old'})).status,410);
    const one=await (await feedback(a.id)).json();assert.deepEqual(one.barrier.waitingFor,[b.id]);
    const two=await (await feedback(b.id)).json();assert.equal(two.playout.phase,'playing');
    assert.equal((await watch('init?id='+stream.id)).status,200);
    assert.equal((await watch('chunk?id='+stream.id+'&seq='+state.anchors[1].seq)).status,200);
    const get=(seq,count)=>watch('chunk?id='+stream.id+'&seq='+seq+(count===undefined?'':'&count='+count));
    const batch=await get(state.firstSeq,12);
    const after=Number(batch.headers.get('x-watch-next-seq'));
    assert.ok(after>state.firstSeq+1 && after<=state.firstSeq+12);
    const singles=[];
    for(let i=state.firstSeq;i<after;i++){
      const piece=await get(i);assert.equal(Number(piece.headers.get('x-watch-next-seq')),i+1);
      singles.push(Buffer.from(await piece.arrayBuffer()));
    }
    assert.deepEqual(Buffer.from(await batch.arrayBuffer()),Buffer.concat(singles));
    const tail=await get(state.lastSeq,12);
    assert.equal(Number(tail.headers.get('x-watch-next-seq')),state.lastSeq+1);
    assert.equal((await get(state.lastSeq+1,12)).status,404);
    assert.equal((await get(state.firstSeq,13)).status,400);
    assert.equal((await get(state.firstSeq,0)).status,400);
  }
  const set=(p,seat,requestId)=>p.ws.send(JSON.stringify({type:'seat',seat,requestId}));
  const acquired=next(a.ws,e=>e.type==='seat'&&e.id===a.id);
  set(a,'A1',1);assert.equal((await acquired).seat,'A1');
  const denied=next(b.ws,e=>e.type==='seat-denied');set(b,'A1',2);assert.equal((await denied).reason,'occupied');
  const state=next(b.ws,e=>e.type==='state'&&e.id===a.id);
  a.ws.send(JSON.stringify({type:'state',state:{x:0,z:5,yaw:0,speech:.7,seated:1,jump:.5,jumpHeight:.2}}));
  const sitting=(await state).state;
  assert.equal(sitting.speech,.7);
  assert.equal(sitting.jumpHeight,0);
  assert.equal(sitting.jump,-1);
  // A standing spectator can occupy an elevated surface without claiming that seat.
  const standingOnBack=next(a.ws,e=>e.type==='state'&&e.id===b.id);
  b.ws.send(JSON.stringify({type:'state',state:{x:.278,z:19.529,yaw:0,jump:-1,jumpHeight:.887}}));
  const standingPose=(await standingOnBack).state;
  assert.equal(standingPose.jump,-1);
  assert.equal(standingPose.jumpHeight,.887);
  await wait(45); // Room broadcasts accept up to one pose every 35 ms.
  const onRearLanding=next(a.ws,e=>e.type==='state'&&e.id===b.id);
  b.ws.send(JSON.stringify({type:'state',state:{x:0,z:16.5,yaw:0,jump:-1}}));
  assert.equal((await onRearLanding).state.z,16.5);
  const rtc=next(b.ws,e=>e.type==='voice-signal');a.ws.send(JSON.stringify({type:'voice-signal',to:b.id,candidate:null}));
  assert.deepEqual(await rtc,{type:'voice-signal',from:a.id,candidate:null});
  const privateLogin=await login(pw,'private viewer',true);
  assert.equal((await privateLogin.json()).hideIP,true);
  const privateJoined=next(a.ws,e=>e.type==='peer-join');
  const observer=await client(privateLogin.headers.get('set-cookie').split(';')[0]),heard=[],others=[];
  assert.equal((await privateJoined).peer.hideIP,true);
  assert.deepEqual(observer.hello.peers.map(p=>p.hideIP),[false,false,true]);
  assert.equal(observer.hello.peers.find(p=>p.id===a.id).team,'FURIA');
  await t.test('suppress silent repeats and animation residue, preserving speech, movement and props',async()=>{
    const received=[[],[],[]];
    const viewers=[a,b,observer];
    const listeners=received.map(events=>(raw,binary)=>{
      if(binary)return;
      const event=JSON.parse(raw);
      if(event.type==='state')events.push(event);
    });
    viewers.forEach(({ws},i)=>ws.on('message',listeners[i]));
    try {
      const pose={x:1,z:4,yaw:0,seated:1,speech:0};
      for(const change of [{},{jumpHeight:2},{speech:.6},{speech:.6},{speech:0},
          {item:'flashlight'},{raised:true},{gazeX:.01},
          {headTurn:6e-10,turn:1e-25,stopPulse:1e-17,gazeX:.01+1e-15},
          {headTurn:1.2e-9},{x:1+1e-12}]){
        await wait(50);
        a.ws.send(JSON.stringify({type:'state',state:Object.assign(pose,change)}));
        const pong=once(a.ws,'pong');a.ws.ping();await pong;
      }
      const barrier=viewers.map(p=>next(p.ws,e=>e.type==='seat'&&e.requestId==='poses-done'));
      set(a,'A1','poses-done');await Promise.all(barrier);
      assert.deepEqual(received[0],[]);
      assert.deepEqual(received[1],received[2]);
      const states=received[1].map(e=>e.state);
      assert.deepEqual(states.map(s=>s.speech),[0,.6,.6,0,0,0,0,0,0]);
      assert.equal(states[4].item,'flashlight');
      assert.equal(states[5].raised,true);
      assert.equal(states[6].gazeX,.01);
      assert.equal(states[7].headTurn,1.2e-9,'compare against the last transmitted state');
      assert.equal(states[8].x,1+1e-12,'never quantize positions');
      const late=await client();
      assert.deepEqual(late.hello.peers.find(p=>p.id===a.id).state,states.at(-1));
      const departed=next(b.ws,e=>e.type==='peer-leave'&&e.id===late.id);
      late.ws.close();await departed;
    } finally {
      viewers.forEach(({ws},i)=>ws.off('message',listeners[i]));
    }
  });
  b.ws.on('message',(raw,bin)=>{if(bin)heard.push(raw);});
  observer.ws.on('message',(raw,bin)=>{if(bin)others.push(raw);});
  const targetFrame=id=>Buffer.concat([Buffer.from(id),Buffer.alloc(1280,91)]);
  async function subscribe(enabled) {
    const notice=next(a.ws,e=>e.type==='voice-fallback'&&e.from===b.id&&e.enabled===enabled);
    b.ws.send(JSON.stringify({type:'voice-fallback',to:a.id,enabled}));await notice;
  }
  async function barrier(id){
    const ack=next(b.ws,e=>e.type==='seat'&&e.requestId===id);
    set(a,'A1',id);await ack;
  }
  a.ws.send(targetFrame(b.id));await barrier('pre-subscription');assert.equal(heard.length,0);
  await subscribe(true);
  for(let i=0;i<16;i++)a.ws.send(targetFrame(b.id));
  a.ws.send(targetFrame(observer.id));await barrier('after-audio');
  assert.ok(heard.length>=1&&heard.length<16);
  assert.equal(heard[0].subarray(0,36).toString(),a.id);
  assert.deepEqual(heard[0].subarray(36),Buffer.alloc(1280,91));
  assert.equal(others.length,0);
  await subscribe(false);
  const before=heard.length;a.ws.send(targetFrame(b.id));await barrier('unsubscribed');
  assert.equal(heard.length,before);
  await t.test('one PCM upload reaches only current subscribers and rewrites the source header',async()=>{
    assert.equal(a.hello.pcmFanoutId.length,36);
    const packet=targetFrame(a.hello.pcmFanoutId);
    const setObserver=async enabled=>{
      const notice=next(a.ws,e=>e.type==='voice-fallback'&&e.from===observer.id&&e.enabled===enabled);
      observer.ws.send(JSON.stringify({type:'voice-fallback',to:a.id,enabled}));
      await notice;
    };
    async function upload(requestId){
      const acks=[b,observer].map(p=>next(p.ws,e=>e.type==='seat'&&e.requestId===requestId));
      a.ws.send(packet);
      set(a,'A1',requestId);
      await Promise.all(acks);
    }
    await subscribe(true);
    await upload('one-listener');
    assert.equal(heard.length,before+1);
    assert.equal(others.length,0);
    await setObserver(true);
    await upload('two-listeners');
    assert.equal(heard.length,before+2);
    assert.equal(others.length,1);
    for(const frames of [heard,others])assert.deepEqual(frames.at(-1),targetFrame(a.id));
    await subscribe(false);
    await upload('unsubscribed-listener');
    assert.equal(heard.length,before+2);
    assert.equal(others.length,2);
    await setObserver(false);
    await upload('no-listeners');
    assert.equal(heard.length,before+2);
    assert.equal(others.length,2);
    const listener=await client();
    const subscribed=next(a.ws,e=>e.type==='voice-fallback'&&e.from===listener.id&&e.enabled);
    listener.ws.send(JSON.stringify({type:'voice-fallback',to:a.id,enabled:true}));
    await subscribed;
    const left=next(a.ws,e=>e.type==='peer-leave'&&e.id===listener.id);
    listener.ws.close();await left;
    const replacement=await client();
    let audio=0;
    replacement.ws.on('message',(raw,binary)=>{if(binary)audio++;});
    const done=next(replacement.ws,e=>e.type==='seat'&&e.requestId==='reconnected');
    await upload('reconnected');await done;
    assert.equal(audio,0,'a new connection must subscribe independently');
    const departed=next(a.ws,e=>e.type==='peer-leave'&&e.id===replacement.id);
    replacement.ws.close();await departed;
  });
  for(const [from,to] of [[a,observer],[observer,a]]) {
    const signals=[];
    function collect(raw,bin){
      if(!bin && JSON.parse(raw).type==='voice-signal')signals.push(JSON.parse(raw));
    }
    to.ws.on('message',collect);
    const requestId='private-signal-'+from.id;
    const ack=next(to.ws,e=>e.type==='seat'&&e.requestId===requestId);
    from.ws.send(JSON.stringify({type:'voice-signal',to:to.id,candidate:{candidate:'candidate:1 1 udp 1 192.0.2.1 10000 typ host'}}));
    set(from,from===a?'A1':observer.hello.peers.find(p=>p.id===observer.id).seat,requestId);
    await ack;
    to.ws.off('message',collect);
    assert.deepEqual(signals,[]);

    const subscribed=next(from.ws,e=>e.type==='voice-fallback'&&e.from===to.id&&e.enabled);
    to.ws.send(JSON.stringify({type:'voice-fallback',to:from.id,enabled:true}));
    await subscribed;
    const audio=new Promise(resolve=>{
      function receive(raw,bin){
        if(bin){to.ws.off('message',receive);resolve(raw);}
      }
      to.ws.on('message',receive);
    });
    from.ws.send(targetFrame(to.id));
    assert.deepEqual(await audio,targetFrame(from.id));
  }
  const invalid=once(observer.ws,'close');observer.ws.send(Buffer.alloc(99));
  assert.equal((await invalid)[0],1003);
  const leave=next(b.ws,e=>e.type==='peer-leave'&&e.id===a.id);a.ws.close();assert.equal((await leave).id,a.id);
  const rejoined=await client();
  assert.deepEqual(rejoined.hello.peers.find(p=>p.id===rejoined.id).gear,loadout);
  assert.notEqual(rejoined.hello.ticket.id,a.hello.ticket.id);
  const rejoinedLeft=next(b.ws,e=>e.type==='peer-leave' && e.id===rejoined.id);
  rejoined.ws.close();await rejoinedLeft;
  assert.equal((await (await watch('status')).json()).active,false);
  assert.equal((await watch('init?id='+stream.id)).status,410);
  const reclaimed=next(b.ws,e=>e.type==='seat'&&e.id===b.id);set(b,'A1',3);assert.equal((await reclaimed).seat,'A1');
  // Reauthenticating rotates its cookie (S10: prior token is deleted) while sharing its logout group.
  const rotate=await fetch(origin+'/api/login',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},
    body:JSON.stringify({roomId:id,name:'other tab',password:pw})});
  const firstCookie=cookie;
  assert.equal((await (await fetch(origin+'/api/room',{headers:{cookie:firstCookie}})).json()).authenticated,false);
  cookie=rotate.headers.get('set-cookie').split(';')[0];
  const rotated=await client();
  const outsiderCookie=(await login(pw)).headers.get('set-cookie').split(';')[0];
  const logout=(originHeader)=>fetch(origin+'/api/logout',{method:'POST',headers:{cookie,origin:originHeader}});
  assert.equal((await logout('http://unrelated.invalid')).status,403);
  const ended=[once(b.ws,'close'),once(rotated.ws,'close')];
  const loggedOut=await logout(origin);
  assert.match(loggedOut.headers.get('set-cookie'),/Max-Age=0/);
  assert.deepEqual((await Promise.all(ended)).map(a=>a[0]),[4001,4001]);
  assert.equal((await logout(origin)).status,200);
  for(const key of [cookie,firstCookie,outsiderCookie]) {
    const s=await (await fetch(origin+'/api/room',{headers:{cookie:key}})).json();
    assert.equal(s.authenticated,key===outsiderCookie);
    assert.equal(s.count,0);
  }
  cookie=outsiderCookie;
  await marksExpired;
  const arrivals=await Promise.all(Array.from({length:12},()=>client()));
  assert.ok(arrivals.every(arrival=>arrival.hello.marks.length===0));
  assert.equal(new Set(arrivals.map(a=>a.hello.ticket.id)).size,12);
  assert.equal(new Set(arrivals.map(a=>a.hello.ticket.seat)).size,12);
  assert.equal((await login(pw)).status,409);
  for(const ws of open)ws.terminate();
  await stop();await start(1);
  assert.equal((await (await fetch(origin+'/api/room')).json()).roomId,id);
  cookie=(await login(pw)).headers.get('set-cookie').split(';')[0];
  const expiring=await client();
  assert.equal(expiring.hello.ticket.showName,'冬季总决赛');
  assert.equal((await once(expiring.ws,'close'))[0],4001);
  assert.equal((await (await fetch(origin+'/api/room',{headers:{cookie}})).json()).authenticated,false);
  assert.equal((await savedInfo(rememberedCookie)).rememberedName,'device viewer');
  await stop();
  const configPath=path.join(data,'room.json');
  const fixture=JSON.parse(await readFile(configPath,'utf8'));
  // Replace only the single-argument lottery draw inside this child process.
  const fixedDraw=`import crypto from 'node:crypto';import {syncBuiltinESMExports} from 'node:module';
    const draw=crypto.randomInt;crypto.randomInt=(...args)=>args.length===1?args[0]-1:draw(...args);
    syncBuiltinESMExports();`;
  await start(43200,['--import','data:text/javascript,'+encodeURIComponent(fixedDraw)]);
  cookie=(await login(pw)).headers.get('set-cookie').split(';')[0];
  const occupant=await client(), scout=await client();
  assert.equal(occupant.hello.ticket.seat,'H23');
  assert.equal(scout.hello.ticket.seat,'H22');
  const anchor=scout.hello.peers.find(peer=>peer.id===scout.id).state;
  const released=next(occupant.ws,e=>e.type==='peer-leave' && e.id===scout.id);
  scout.ws.close();await released;
  const moved=next(occupant.ws,e=>e.type==='seat' && e.requestId==='moved');
  set(occupant,'H22','moved');assert.equal((await moved).seat,'H22');
  const newcomer=await client();
  const arrival=newcomer.hello.peers.find(peer=>peer.id===newcomer.id);
  assert.equal(arrival.ticket.seat,'H22');
  assert.equal(arrival.seat,null);
  assert.equal(arrival.state.seated,0);
  assert.equal(arrival.state.heldTicket,1);
  assert.equal(arrival.state.ticketShow,1);
  const dx=arrival.state.x-anchor.x,dz=arrival.state.z-anchor.z;
  assert.ok(Math.hypot(dx,dz)>.85);
  assert.ok(dx*Math.sin(anchor.yaw)+dz*Math.cos(anchor.yaw)>.5);
  assert.ok(Math.abs(Math.atan2(-dx,-dz)-arrival.state.yaw)<1e-9);
  assert.equal(newcomer.hello.peers.find(peer=>peer.id===occupant.id).seat,'H22');
  const refused=next(newcomer.ws,e=>e.type==='seat-denied');
  set(newcomer,'H22','retry');assert.equal((await refused).reason,'occupied');
  const ownerLeft=next(newcomer.ws,e=>e.type==='peer-leave' && e.id===occupant.id);
  occupant.ws.close();await ownerLeft;
  const seated=next(newcomer.ws,e=>e.type==='seat' && e.requestId==='sit');
  set(newcomer,'H22','sit');assert.equal((await seated).seat,'H22');
  await stop();
  fixture.hash='ab'.repeat(32);
  await writeFile(configPath,JSON.stringify(fixture));
  await start();
  assert.equal((await savedInfo(rememberedCookie)).rememberedName,null);
  assert.equal((await rememberLogin('',rememberedCookie)).status,401);
});
