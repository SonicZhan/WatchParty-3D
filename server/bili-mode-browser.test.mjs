import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// The production broadcast page runs with offline iframe and stream fixtures.
test('Chinese programme uses an offline Bilibili player fixture', {timeout:45000}, async t => {
  const exe=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if(!existsSync(exe)){t.skip('Set CHROME_BIN to a Chromium browser');return;}
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  let direct = false;
  const server=http.createServer(async(req,res)=>{
    const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1);
    if (direct && name === 'api/bili-advent') {
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
        state:'live', qn:10000, url:'https://fixture.invalid/original.m3u8',
      }));
      return;
    }
    if (direct && name === 'vendor/hls-1.6.13.min.js') {
      res.writeHead(200,{'content-type':'text/javascript'}).end(`
        window.Hls=class {
          static Events={ERROR:'error'};
          static isSupported(){return true}
          on(){}
          attachMedia(v){this.v=v}
          loadSource(url){
            window.resolvedUrl=url;
            const c=document.createElement('canvas');c.width=640;c.height=360;
            c.getContext('2d').fillRect(0,0,640,360);
            this.v.srcObject=c.captureStream(10);
          }
          destroy(){}
        };`);
      return;
    }
    const file=path.resolve(root,name);
    if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
    try {const body=await readFile(file);res.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript':'text/html'}).end(body);}
    catch {res.writeHead(404).end();}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>server.close());
  const tmp=await realpath(os.tmpdir()), profile=await mkdtemp(path.join(tmp,'guansai-bili-test-'));
  const browser=spawn(exe,['--headless=new','--disable-gpu','--disable-background-networking','--disable-site-isolation-trials',
    '--no-first-run','--autoplay-policy=no-user-gesture-required','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
  const jobs=new Map();let session,n=0,buffer=Buffer.alloc(0),fixtureRequests=0;
  function call(method,params={},sid=session){return new Promise((resolve,reject)=>{
    const id=++n;jobs.set(id,{resolve,reject});browser.stdio[3].write(JSON.stringify({id,method,params,sessionId:sid||undefined})+'\0');
  });}
  browser.stdio[4].on('data',data=>{
    buffer=Buffer.concat([buffer,data]);let end;
    while((end=buffer.indexOf(0))>=0){
      const msg=JSON.parse(buffer.subarray(0,end));buffer=buffer.subarray(end+1);
      if(msg.method==='Fetch.requestPaused'){
        fixtureRequests++;
        const fixture=`<!doctype html><script>addEventListener('message',e=>{if(e.data&&e.data.fixtureEvent){parent.postMessage('playerOperation-'+JSON.stringify(e.data.fixtureEvent),'*');return}if(typeof e.data==='string'&&e.data.startsWith('setPlayer-')){const p=JSON.parse(e.data.slice(10));parent.postMessage({fixtureCommand:p},'*');if(p.type==='play'&&p.value)parent.postMessage('playerOperation-'+JSON.stringify({type:'playing',value:{}}),'*')}});setTimeout(()=>parent.postMessage('playerOperation-'+JSON.stringify({type:'playing',value:{}}),'*'),100);</script>`;
        call('Fetch.fulfillRequest',{requestId:msg.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from(fixture).toString('base64')},msg.sessionId).catch(()=>{});
      }
      const job=jobs.get(msg.id);if(job){jobs.delete(msg.id);msg.error?job.reject(Error(msg.error.message)):job.resolve(msg.result);}
    }
  });
  browser.once('exit',()=>{for(const job of jobs.values())job.reject(Error('Browser exited'));jobs.clear();});
  t.after(async()=>{
    if(browser.exitCode===null){const exited=once(browser,'exit');call('Browser.close',{},null).catch(()=>{});await exited;}
    const resolved=await realpath(profile);
    if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('guansai-bili-test-'))await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:180});
  });
  const {targetId}=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId,flatten:true},null)).sessionId;
  await call('Fetch.enable',{patterns:[{urlPattern:'https://www.bilibili.com/blackboard/live/live-activity-player.html*'}]});
  await call('Page.enable');
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`window.fixtureCommands=[];addEventListener('message',e=>{if(e.data?.fixtureCommand)fixtureCommands.push(e.data.fixtureCommand)});`});
  await call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/huya-source.html?lang=zh`});
  async function run(expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
  const result=await run(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{const f=document.querySelector('#player iframe');if(f&&document.querySelector('#status').textContent===''){clearInterval(timer);resolve({src:f.src,status:document.querySelector('#status').textContent});}else if(++n>100){clearInterval(timer);reject(Error('Player did not reach playing state'));}},50)})`);
  assert.match(result.src,/^https:\/\/www\.bilibili\.com\/blackboard\/live\/live-activity-player\.html\?/);
  assert.ok(fixtureRequests>=1,'Bilibili iframe fixture was requested');
  assert.equal(result.status,'');
  const state=await run(`(async()=>{await new Promise(r=>setTimeout(r,200));return {commands:fixtureCommands,src:document.querySelector('#player iframe').src}})()`);
  assert.ok(state.commands.some(x=>x.type==='switchQuality'&&x.value==='10000'),'first playing requests original quality');
  const params=new URL(state.src).searchParams;
  assert.equal(params.get('cid'),'21622811');
  for(const [key,value] of Object.entries({enableCtrlUI:'0',sendpanel:'0',send:'0',entrance:'0',recommend:'0'}))assert.equal(params.get(key),value,key);
  await run(`document.querySelector('#player iframe').contentWindow.postMessage({fixtureEvent:{type:'liveStateChange',value:{status:0}}},'*')`);
  await new Promise(r=>setTimeout(r,100));
  assert.match(await run(`document.querySelector('#status').textContent`),/已下播/);
  await run(`document.querySelector('#player iframe').contentWindow.postMessage({fixtureEvent:{type:'playing',value:{}}},'*')`);
  await new Promise(r=>setTimeout(r,100));
  assert.equal(await run(`document.querySelector('#status').textContent`),'');
  assert.equal(await run(`document.querySelectorAll('#player iframe').length`),1,'without playurl the native player remains');
  // Feed a real canvas stream to the actual video element while stubbing only
  // HLS transport. A decoded frame is required before the iframe may disappear.
  await run(`window.Hls=class {static Events={ERROR:'error'};static isSupported(){return true}on(){} attachMedia(v){this.v=v}loadSource(){const c=document.createElement('canvas');c.width=128;c.height=72;c.getContext('2d').fillRect(0,0,128,72);this.v.srcObject=c.captureStream(10)}destroy(){}}`);
  await run(`document.querySelector('#player iframe').contentWindow.postMessage({fixtureEvent:{type:'playing',value:{playurl:'https://fixture.invalid/live.m3u8'}}},'*')`);
  const takeover=await run(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{const v=document.querySelector('#player video');if(v&&v.dataset.playing&&v.videoWidth){clearInterval(timer);resolve({width:v.videoWidth,frames:!!v.requestVideoFrameCallback,iframe:!!document.querySelector('#player iframe')})}else if(++n>100){clearInterval(timer);reject(Error('direct media did not play'))}},50)})`);
  assert.equal(takeover.width,128);assert.equal(takeover.iframe,false);
  await run(`document.querySelector('#player video').dispatchEvent(new Event('error'))`);
  await run(`new Promise((resolve,reject)=>{let n=0;const timer=setInterval(()=>{if(document.querySelector('#player iframe')&&!document.querySelector('#player video')){clearInterval(timer);resolve()}else if(++n>100){clearInterval(timer);reject(Error('failed media did not fall back'))}},50)})`);
  assert.equal(await run(`document.querySelectorAll('#player iframe').length`),1,'fatal playback failure restores native player');

  await call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/huya-source.html?lang=bili1883358196&roomChannel=1`});
  const advent = await run(`(async () => {
    for (let i=0; i<100; i++) {
      if (window.fixtureCommands?.some(c => c.type === 'switchQuality')) break;
      await new Promise(r => setTimeout(r,50));
    }
    const frame=document.querySelector('#player iframe');
    frame.contentWindow.postMessage({fixtureEvent:{type:'playing',value:{quality:'250'}}},'*');
    await new Promise(r => setTimeout(r,100));
    return {url:frame.src,commands:fixtureCommands};
  })()`);
  assert.equal(new URL(advent.url).searchParams.get('cid'),'1883358196');
  assert.deepEqual(advent.commands.filter(c => c.type === 'switchQuality').map(c => c.value),['10000']);
  assert.ok(advent.commands.some(c => c.type === 'setDanmaku' && c.value.display && c.value.density === 25 && c.value.area === 25 && c.value.opacity === 75));
  const beforeDirect = fixtureRequests;
  direct = true;
  await call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/huya-source.html?lang=bili1883358196&roomChannel=1&direct=1`});
  const source = await run(`(async () => {
    for (let i=0; i<120 && !document.querySelector('#player video[data-playing]'); i++) {
      await new Promise(r=>setTimeout(r,50));
    }
    return { url:window.resolvedUrl, width:document.querySelector('#player video')?.videoWidth,
      iframe:!!document.querySelector('#player iframe'), qualityCommands:fixtureCommands.filter(c=>c.type==='switchQuality').length };
  })()`);
  assert.deepEqual(source,{url:'https://fixture.invalid/original.m3u8',width:640,iframe:false,qualityCommands:0});
  assert.equal(fixtureRequests,beforeDirect,'server-resolved playback must not also open a platform player');
});
