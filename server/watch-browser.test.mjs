import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {WebmWindow} from './webm-window.mjs';

test('browser MediaRecorder -> relay -> mid-stream MSE playback', {timeout:26000},async t=>{
  const exe=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if(!existsSync(exe)){t.skip('Set CHROME_BIN to a Chromium browser');return;}
  const tmp=await realpath(os.tmpdir());
  const profile=await mkdtemp(path.join(tmp,'guansai-watch-test-'));
  const browser=spawn(exe,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run',
    '--autoplay-policy=no-user-gesture-required','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
  const jobs=new Map();let session,n=0,buffer=Buffer.alloc(0);
  function call(method,params={},sid=session){
    return new Promise((resolve,reject)=>{
      const id=++n;jobs.set(id,{resolve,reject});
      browser.stdio[3].write(JSON.stringify({id,method,params,sessionId:sid||undefined})+'\0');
    });
  }
  browser.stdio[4].on('data',data=>{
    buffer=Buffer.concat([buffer,data]);let end;
    while((end=buffer.indexOf(0))>=0){
      const msg=JSON.parse(buffer.subarray(0,end));buffer=buffer.subarray(end+1);
      const job=jobs.get(msg.id);if(!job)continue;
      jobs.delete(msg.id);if(msg.error)job.reject(Error(msg.error.message));else job.resolve(msg.result);
    }
  });
  browser.once('exit',()=>{for(const job of jobs.values())job.reject(Error('Browser exited'));jobs.clear();});
  t.after(async()=>{
    if(browser.exitCode===null){
      const exited=once(browser,'exit');call('Browser.close',{},null).catch(()=>{});await exited;
    }
    const resolved=await realpath(profile);
    if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('guansai-watch-test-'))
      await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:180});
  });
  const {targetId}=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId,flatten:true},null)).sessionId;
  async function run(fn,args=[]){
    const r=await call('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  const blocks=await run(async function(){
    const canvas=document.createElement('canvas');canvas.width=192;canvas.height=96;
    const ctx=canvas.getContext('2d'),stream=canvas.captureStream(20);
    const audio=new AudioContext(),dest=audio.createMediaStreamDestination(),osc=audio.createOscillator();
    osc.connect(dest);osc.start();await audio.resume();stream.addTrack(dest.stream.getAudioTracks()[0]);
    const chunks=[],rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoKeyFrameIntervalDuration:900});
    rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    const ended=new Promise(resolve=>rec.onstop=resolve);
    let i=0;const timer=setInterval(()=>{ctx.fillStyle='rgb('+((i++*51)%255)+',60,80)';ctx.fillRect(0,0,192,96);},45);
    rec.start(180);await new Promise(r=>setTimeout(r,4400));rec.stop();await ended;
    clearInterval(timer);stream.getTracks().forEach(t=>t.stop());await audio.close();
    return Promise.all(chunks.map(async b=>Array.from(new Uint8Array(await b.arrayBuffer()))));
  });
  const w=new WebmWindow();for(const b of blocks)w.append(Buffer.from(b));w.flush();
  assert.ok(w.liveMs>3000);
  const anchor=w.chunks.findIndex(c=>c.key&&c.timeMs>700);assert.ok(anchor>0);
  const content=[w.init,...w.chunks.slice(anchor).map(c=>c.data)].map(b=>b.toString('base64'));
  const result=await run(async function(parts,seek){
    const video=document.createElement('video');video.muted=true;document.body.append(video);
    const ms=new MediaSource(),url=URL.createObjectURL(ms);
    const open=new Promise(r=>ms.addEventListener('sourceopen',r,{once:true}));video.src=url;await open;
    const sb=ms.addSourceBuffer('video/webm;codecs=vp8,opus');
    for(const p of parts){
      const done=new Promise((r,j)=>{sb.onupdateend=r;sb.onerror=()=>j(Error('MSE append error'));});
      sb.appendBuffer(Uint8Array.from(atob(p),v=>v.charCodeAt(0)));await done;
    }
    ms.endOfStream();video.currentTime=Math.max(sb.buffered.start(0)+.09,seek+.09);
    await video.play();
    const frame=await Promise.race([new Promise(r=>video.requestVideoFrameCallback((_,m)=>r(m.mediaTime))),
      new Promise((_,j)=>setTimeout(()=>j(Error('No composited frame')),2500))]);
    const answer={frame,width:video.videoWidth,range:[sb.buffered.start(0),sb.buffered.end(sb.buffered.length-1)]};
    video.pause();URL.revokeObjectURL(url);return answer;
  },[content,w.chunks[anchor].timeMs/1000]);
  assert.equal(result.width,192);assert.ok(result.frame>.7);
  t.diagnostic(JSON.stringify({recorderBlobs:blocks.length,clusters:w.chunks.length,anchorMs:w.chunks[anchor].timeMs,...result}));
});
