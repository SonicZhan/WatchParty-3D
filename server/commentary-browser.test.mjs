import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {commentaryFfmpegArgs,commentaryFrameRate,parseCommentarySegments} from './douyu-commentary.mjs';
import {matchCommentaryFrames} from './commentary-align.mjs';

// The test page runs in a real Chromium process. The fixture replaces the external
// platforms, and both the browser and server use their production media code.
async function exercise() {
  const realCreate = document.createElement.bind(document);
  let audio;
  document.createElement = function(...args) {
    const element = realCreate(...args);
    if (args[0] === 'audio') audio = element;
    return element;
  };
  let volume = 0.7;
  const states = [];
  const programme = window.createBiliProgramme({
    stage:document.querySelector('#stage'),status:document.querySelector('#status'),
    volume:()=>volume,confirmSound(){},announce(_,detail){states.push(detail);},
  });
  programme.setPeer('offline-peer');
  const delay = ms => new Promise(r => setTimeout(r,ms));
  async function until(check, message, timeout=28000) {
    const start=performance.now();
    while(performance.now()-start<timeout){const result=check();if(result)return result;await delay(100);}
    throw Error(message);
  }
  const video=await until(()=>document.querySelector('video[data-playing]'),'Official video did not decode');
  if (!audio) throw Error('The programme did not create the commentary audio element');
  document.createElement = realCreate;
  const ac = new AudioContext();
  function meter(media) {
    const analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    ac.createMediaElementSource(media).connect(analyser).connect(ac.destination);
    const spectrum = new Uint8Array(analyser.frequencyBinCount);
    return () => {
      analyser.getByteFrequencyData(spectrum);
      const peak = spectrum.indexOf(Math.max(...spectrum));
      return {hz:peak * ac.sampleRate / analyser.fftSize, level:spectrum[peak]};
    };
  }
  const officialTone=meter(video),commentaryTone=meter(audio);
  await ac.resume();
  const hasTone=(sample,hz)=>sample.level>100 && Math.abs(sample.hz-hz)<45;
  const official=await until(()=>{const t=officialTone();return !video.muted && audio.muted && hasTone(t,440) && t;},'Official soundtrack did not play');
  await fetch('/fixture-mode/live',{method:'POST'});
  programme.setPeer('live-peer');
  await until(()=>states.at(-1)?.includes('等待玩机器解说对齐'),'The programme did not enter alignment');
  const aligning={officialMuted:video.muted,commentaryMuted:audio.muted};
  let decoded=0,peakHz=0,syncAt;
  while (decoded<4) {
    const tone=await until(()=>{const t=commentaryTone();return video.muted && !audio.muted && !audio.paused && hasTone(t,880) && t;},'Commentary did not align and decode');
    syncAt ??= performance.now();
    peakHz=tone.hz;decoded++;
    await delay(170);
  }
  video.dispatchEvent(new Event('waiting'));
  const waiting={officialMuted:video.muted,commentaryMuted:audio.muted,detail:states.at(-1)};
  const resumed=await until(()=>{const t=commentaryTone();return video.muted && !audio.muted && hasTone(t,880) && t;},'Commentary did not resume after waiting');
  const before = {states:[...states], syncAt, decoded, peakHz, videoTime:video.currentTime,
    audioTime:audio.currentTime, videoReady:video.readyState, audioReady:audio.readyState,
    audioPaused:audio.paused, sourceMuted:video.muted, frames:video.getVideoPlaybackQuality().totalVideoFrames};
  volume=0;
  programme.applyVolume();
  before.immediateVolume = audio.volume;
  volume=0.7;
  programme.applyVolume();
  await fetch('/fixture-mode/offline',{method:'POST'});
  const restored=await until(()=>{const t=officialTone();return !video.muted && audio.muted && !video.paused && hasTone(t,440) && t;},'Explicit offline did not restore official audio');
  const result = {...before,official,aligning,waiting,resumed,restored,final:states.at(-1)};
  programme.close();
  await ac.close();
  return result;
}

test('Edge aligns independently decoded programme and commentary, decodes AAC, and restores source', {timeout:65000}, async t => {
  const exe = process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!existsSync(exe) || spawnSync('ffmpeg',['-version'],{windowsHide:true}).error?.code==='ENOENT')
    return t.skip('FFmpeg and Chromium required');
  const temp = await mkdtemp(path.join(tmpdir(),'guansai-commentary-browser-'));
  const generation = 'ab'.repeat(16);
  let browser;
  function ff(args) {
    const r = spawnSync('ffmpeg',args,{cwd:temp,windowsHide:true,maxBuffer:4*1024*1024});
    assert.equal(r.status,0,r.stderr.toString().slice(-1500));
    return r.stdout;
  }
  const server = http.createServer();
  t.after(async () => {
    if (browser && browser.exitCode===null && browser.signalCode===null) {
      const exit=once(browser,'exit');browser.kill();await exit;
    }
    server.closeAllConnections();server.close();
    await rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  });
  const scene = "nullsrc=s=16x9:r=8,geq=lum='120+49*sin(X*0.52+Y*0.27+T*(0.56+X*0.07))+42*cos(Y+T*(1.3+Y*0.23)+0.015*T*T)':cb=128:cr=128,scale=320:180:flags=neighbor";
  ff(['-v','error','-f','lavfi','-i',scene,'-f','lavfi','-i','sine=frequency=880:sample_rate=48000',
    '-t','52','-c:v','ffv1','-c:a','pcm_s16le','commentary.mkv']);
  ff(['-v','error','-ss','8','-i','commentary.mkv','-f','lavfi','-i','sine=frequency=440:sample_rate=48000',
    '-t','42','-map','0:v','-map','1:a','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',
    '-g','8','-c:a','aac','-movflags','+faststart','official.mp4']);
  ff(['-v','error','-i','official.mp4','-c','copy','-hls_time','1','-hls_playlist_type','vod',
    '-hls_segment_filename','official-%02d.ts','official.m3u8']);
  const args = commentaryFfmpegArgs('commentary.mkv',generation);
  // Only replace the network transport with a local demuxer. Output args are unchanged.
  const gray = ff(['-hide_banner','-i','commentary.mkv',...args.slice(args.indexOf('-i')+2)]);
  const reference = Array.from({length:gray.length/144},(_,i)=>({time:i/commentaryFrameRate,gray:gray.subarray(i*144,(i+1)*144)}));
  const segments = parseCommentarySegments(await readFile(path.join(temp,'segments.csv'),'utf8'),generation);
  const mainJs = await readFile(new URL('../bili-commentary.js',import.meta.url));
  const programmeJs = await readFile(new URL('../bili-programme.js',import.meta.url));
  const hlsJs = await readFile(new URL('../vendor/hls-1.6.13.min.js',import.meta.url));
  const official = await readFile(path.join(temp,'official.m3u8'),'utf8');
  let started = 0;
  let online = false;
  const matches = [];
  let finish;
  const complete = new Promise(resolve => {finish=resolve;});
  server.on('request',async (req,res) => {
    try {
      const url = req.url;
      const send = (type,body) => res.writeHead(200,{'content-type':type,'cache-control':'no-store'}).end(body);
      if (url === '/') {
        started=Date.now();
        return send('text/html; charset=utf-8', '<main id="stage"></main><p id="status"></p><script src="/hls.js"></script><script src="/controller.js"></script><script src="/programme.js"></script><script>('+
          exercise.toString()+')().catch(e=>({error:String(e),stack:e.stack})).then(r=>fetch("/result",{method:"POST",body:JSON.stringify(r)}));</script>');
      }
      if (url === '/hls.js') return send('text/javascript',hlsJs);
      if (url === '/controller.js') return send('text/javascript',mainJs);
      if (url === '/programme.js') return send('text/javascript; charset=utf-8',programmeJs);
      if (/^\/official-\d+\.ts$/.test(url)) return send('video/mp2t',await readFile(path.join(temp,url.slice(1))));
      if (req.method==='POST' && (url==='/fixture-mode/live' || url==='/fixture-mode/offline')) {
        online=url.endsWith('/live');return send('text/plain','OK');
      }
      const published = segments.filter(s => s.end <= 15+(Date.now()-started)/1000);
      const status = {state:'live',generation,audioUrl:'/api/commentary/live.m3u8',
        segmentSeconds:published.map(({seq,start})=>({seq,start})),liveEdgeSeconds:published.at(-1).end};
      if (url === '/api/commentary/status') return send('application/json',JSON.stringify(online ? status : {state:'offline'}));
      if (url === status.audioUrl) {
        const playlist = ['#EXTM3U','#EXT-X-VERSION:3','#EXT-X-TARGETDURATION:3','#EXT-X-MEDIA-SEQUENCE:0'];
        for (const s of published) playlist.push('#EXTINF:'+(s.end-s.start).toFixed(6)+',',s.file);
        return send('application/vnd.apple.mpegurl',playlist.join('\n')+'\n');
      }
      const clip = published.find(s=>url==='/api/commentary/'+s.file);
      if (clip) return send('video/mp2t',await readFile(path.join(temp,clip.file)));
      if (url === '/api/commentary/match' || url === '/result') {
        const parts=[];for await(const part of req) parts.push(part);
        const body=JSON.parse(Buffer.concat(parts));
        if (url === '/result') {finish(body);return send('text/plain','OK');}
        const result=matchCommentaryFrames(body.frames.map(f=>({time:f.time,gray:Buffer.from(f.gray,'base64')})),
          reference.filter(f=>f.time<=status.liveEdgeSeconds));
        matches.push(result);
        return send('application/json',JSON.stringify({...status,...result,epoch:body.epoch}));
      }
      res.writeHead(404).end();
    } catch (error) {res.writeHead(500).end(error.message);}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const mediaUrl='https://fixture.invalid/official.m3u8';
  browser=spawn(exe,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run',
    '--disable-site-isolation-trials','--remote-debugging-pipe',
    '--autoplay-policy=no-user-gesture-required','--user-data-dir='+path.join(temp,'profile'),
    'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe']});
  let sequence=0,session,buffer=Buffer.alloc(0);
  const pending=new Map();
  const call=(method,params={},sid=session)=>new Promise((resolve,reject)=>{
    const id=++sequence;
    pending.set(id,{resolve,reject});
    browser.stdio[3].write(JSON.stringify({id,method,params,sessionId:sid||undefined})+'\0');
  });
  browser.stdio[4].on('data',data=>{
    buffer=Buffer.concat([buffer,data]);
    let end;
    while((end=buffer.indexOf(0))>=0){
      const message=JSON.parse(buffer.subarray(0,end));buffer=buffer.subarray(end+1);
      if (message.method==='Fetch.requestPaused') {
        const {requestId,request}=message.params;
        const isMedia=request.url===mediaUrl;
        const content=isMedia ? official.replace(/^official-\d+\.ts$/gm,name=>origin+'/'+name) :
          '<script>setTimeout(()=>parent.postMessage(\'playerOperation-\'+JSON.stringify({type:"playing",value:{playurl:'+JSON.stringify(mediaUrl)+'}}),"*"),100);</script>';
        call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[
          {name:'Content-Type',value:isMedia?'application/vnd.apple.mpegurl':'text/html'},
          {name:'Access-Control-Allow-Origin',value:'*'},
        ],body:Buffer.from(content).toString('base64')},message.sessionId).catch(error=>finish({error:String(error)}));
      }
      const job=pending.get(message.id);
      if(job){pending.delete(message.id);message.error?job.reject(Error(message.error.message)):job.resolve(message.result);}
    }
  });
  browser.once('exit',()=>{for(const job of pending.values())job.reject(Error('Browser exited'));pending.clear();});
  const {targetId}=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId,flatten:true},null)).sessionId;
  await call('Fetch.enable',{patterns:[
    {urlPattern:'https://www.bilibili.com/blackboard/live/live-activity-player.html*'},
    {urlPattern:mediaUrl},
  ]});
  await call('Page.navigate',{url:origin+'/'});
  const timeout=setTimeout(()=>finish({error:'Browser timed out'}),47000);
  const result=await complete;
  clearTimeout(timeout);
  t.diagnostic(JSON.stringify({matches,result}));
  assert.ok(!result.error,result.error);
  assert.ok(matches.some(m=>m.ok && Math.abs(m.offsetSeconds-8)<=0.4));
  assert.ok(result.decoded>=4 && result.frames>50 && result.sourceMuted && result.audioReady>=3);
  assert.ok(Math.abs(result.official.hz-440)<45 && Math.abs(result.peakHz-880)<45);
  assert.deepEqual(result.aligning,{officialMuted:true,commentaryMuted:true});
  assert.equal(result.waiting.officialMuted,true);
  assert.equal(result.waiting.commentaryMuted,true);
  assert.match(result.waiting.detail,/等待玩机器解说对齐/);
  assert.ok(Math.abs(result.resumed.hz-880)<45);
  assert.equal(result.immediateVolume,0);
  assert.ok(Math.abs(result.restored.hz-440)<45);
  assert.match(result.final,/官播原声/);
});
