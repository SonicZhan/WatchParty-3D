import {test} from 'node:test';
import {isolatedRoomEnv} from './fixtures/local-room.mjs';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
test('two viewers share synthetic moving score text at the measured egress budget', {timeout:85000},async t=>{
  const exe=process.env.CHROME_BIN||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if(!existsSync(exe)){t.skip('CHROME_BIN unavailable');return;}
  const tmp=await realpath(os.tmpdir()),dir=await mkdtemp(path.join(tmp,'cinema-hd-test-'));
  const free=net.createServer().listen(0,'127.0.0.1');await once(free,'listening');
  const port=free.address().port;await new Promise(r=>free.close(r));
  const origin='http://127.0.0.1:'+port;
  const srv=spawn(process.execPath,[fileURLToPath(new URL('./room.mjs',import.meta.url))],{env:isolatedRoomEnv({
    ROOM_PORT:String(port),ROOM_DATA_DIR:path.join(dir,'room'),ROOM_ID:'87654321',ROOM_PASSWORD:'synthetic-quality-only',
  }),windowsHide:true});
  const browser=spawn(exe,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required','--remote-debugging-pipe','--user-data-dir='+path.join(dir,'edge'),'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
  let seq=0,buf=Buffer.alloc(0);const jobs=new Map();
  function call(method,params={},sessionId){return new Promise((resolve,reject)=>{
    const id=++seq;jobs.set(id,{resolve,reject});browser.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
  });}
  browser.stdio[4].on('data',d=>{buf=Buffer.concat([buf,d]);let i;
    while((i=buf.indexOf(0))>=0){const m=JSON.parse(buf.subarray(0,i));buf=buf.subarray(i+1);
      const j=jobs.get(m.id);if(j){jobs.delete(m.id);m.error?j.reject(Error(m.error.message)):j.resolve(m.result);}}
  });
  async function js(s,fn,args=[]){const r=await call('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',
    awaitPromise:true,returnByValue:true},s);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  t.after(async()=>{
    if(srv.exitCode===null){const exited=once(srv,'exit');srv.kill();await exited;}
    if(browser.exitCode===null){const exited=once(browser,'exit');void call('Browser.close').catch(()=>{});await exited;}
    const real=await realpath(dir);if(path.dirname(real)===tmp&&path.basename(real).startsWith('cinema-hd-test-'))
      await rm(real,{recursive:true,force:true,maxRetries:6,retryDelay:300});
  });
  await once(srv.stdout,'data');
  async function join(name){
    const {browserContextId}=await call('Target.createBrowserContext');
    const {targetId}=await call('Target.createTarget',{url:origin+'/room.css',browserContextId,newWindow:true});
    const {sessionId:s}=await call('Target.attachToTarget',{targetId,flatten:true});
    for(let i=0;i<60;i++){if(await js(s,()=>location.pathname==='/room.css'&&document.readyState==='complete'))break;await wait(100);}
    await js(s,async function(name){
      document.body.replaceChildren();
      const script=document.createElement('script');script.src='/watch-sync.js';document.head.append(script);
      await new Promise((r,j)=>{script.onload=r;script.onerror=j;});
      const login=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name,password:'synthetic-quality-only',roomId:'87654321'})});
      if(!login.ok)throw Error('login '+login.status);
      window.sock=new WebSocket('ws://'+location.host+'/ws');
      const id=await new Promise(r=>sock.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='welcome')r(m.selfId);});
      window.player=createWatchSync({getPeerId:()=>id,getMemberCount:()=>2,onStatus:s=>{window.statusSample=s;}});
      document.body.append(player.video);
      const record=(_now,m)=>{window.lastPresented={position:m.mediaTime,now:performance.now()};player.video.requestVideoFrameCallback(record);};
      player.video.requestVideoFrameCallback(record);player.connect();
    },[name]);return s;
  }
  const host=await join('publisher');
  await js(host,async function(){
    // Test fixture only: supply an owned canvas and generated audio. No desktop
    // pixels, external stream, user credentials or real capture devices are used.
    const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080;
    const ctx=canvas.getContext('2d',{alpha:false}), texture=document.createElement('canvas');texture.width=1920;texture.height=1080;
    const bg=texture.getContext('2d');let seed=12;
    for(let i=0;i<9500;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;const x=seed%1920;
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;const y=seed%1080;
      bg.fillStyle='hsl('+((x+y)%360)+' 30% '+(19+y%40)+'%)';bg.fillRect(x,y,5+x%32,4+y%18);
    }
    const start=performance.now();let draw=0;
    const drawFrame=()=>{
      const shift=(performance.now()-start)*.13%1920;
      ctx.fillStyle='#28353e';ctx.fillRect(0,0,1920,1080);
      ctx.drawImage(texture,-shift,0);ctx.drawImage(texture,1920-shift,0);
      ctx.fillStyle='#14222c';ctx.fillRect(28,24,430,145);
      ctx.fillStyle='white';ctx.font='bold 28px monospace';ctx.fillText('HOME 12     AWAY 10',45,66);
      ctx.font='15px monospace';ctx.fillText('ROUND 23  |  HP 089  |  ARMOR 100',45,98);
      ctx.fillText('FRAME '+String(++draw).padStart(5,'0'),45,128);
      ctx.fillStyle='#fff';ctx.fillRect(953,540,15,1);ctx.fillRect(960,532,1,16);
      for(let i=0;i<9;i++){ctx.fillStyle=i%2?'#f9c350':'#67baf2';ctx.fillRect((draw*6+i*205)%1920,340+i*49,28,48);}
    };
    drawFrame();window.drawTimer=setInterval(drawFrame,1000/30);
    const stream=canvas.captureStream(30),track=stream.getVideoTracks()[0];
    const audio=new AudioContext(),dest=audio.createMediaStreamDestination(),osc=audio.createOscillator();
    osc.connect(dest);osc.start();await audio.resume();stream.addTrack(dest.stream.getAudioTracks()[0]);
    const settings=track.getSettings.bind(track);
    track.getSettings=()=>({...settings(),displaySurface:'browser'});track.getCaptureHandle=()=>({origin:location.origin,handle:'local-test'});
    navigator.mediaDevices.getDisplayMedia=async options=>{window.captureRequest=options.video;return stream;};
    if(!await player.publish({sourceToken:'local-test'}))throw Error(JSON.stringify(statusSample));
  });
  await wait(6500); const remote=await join('viewer');
  await call('Network.enable',{},remote);
  await call('Network.emulateNetworkConditions',{offline:false,latency:95,downloadThroughput:545000,uploadThroughput:545000},remote);
  const samples=[];
  for(let i=0;i<50;i++){
    await wait(750);
    const read=()=>{const s=window.statusSample,p=window.lastPresented,v=player.video;return {now:Date.now(),width:v.videoWidth,height:v.videoHeight,
      frame:p&&performance.now()-p.now<200&&!v.paused&&!v.seeking?p.position:null,
      ready:s.ready,phase:s.phase,buffer:s.bufferAheadMs,frames:s.frames,mirror:s.localMirror,bps:s.downloadMbps,bytes:s.downloadBytes,
      target:s.captureTarget,actual:s.captureActual,encoded:s.encodedMbps,synced:s.synced,error:s.error,hidden:document.hidden};};
    const [a,b]=await Promise.all([js(host,read),js(remote,read)]);
    samples.push([a,b]);
  }
  const paired=samples.filter(([a,b])=>a.ready&&b.ready&&a.frame!=null&&b.frame!=null&&a.phase==='playing'&&b.phase==='playing');
  const end=samples.at(-1);
  const diffs=paired.map(([a,b])=>Math.abs(a.frame-b.frame)*1000).sort((a,b)=>a-b);
  const live=paired.length?[paired[0][1],paired.at(-1)[1]]:[];
  const mbps=live.length?(live[1].bytes-live[0].bytes)*8/Math.max(1,live[1].now-live[0].now)/1000:null;
  t.diagnostic(JSON.stringify({samples:samples.length,paired:paired.length,p95:diffs[Math.floor(diffs.length*.95)],measuredMbps:mbps,last:end}));
  assert.equal(end[0].target.width,1920);assert.equal(end[0].actual.height,1080);
  assert.ok(paired.length>=4,'insufficient shared playback');
  assert.equal(end[0].height,1080);assert.equal(end[1].width,1920);assert.ok(end[1].bytes>0);
  assert.ok(end[0].mirror);assert.ok(diffs[Math.floor(diffs.length*.95)]<=550);
});
