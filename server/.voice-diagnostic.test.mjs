import {test} from 'node:test';
import {browserGraphics,isolatedRoomEnv,outsideViewerFixture} from './fixtures/local-room.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const require=createRequire(import.meta.url);
const executable=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let playwright;
try {
  const paths=[process.cwd(),process.env.CODEX_MCP_NODE_PATH].filter(Boolean);
  playwright=require(require.resolve('playwright',{paths}));
} catch {}

const placement = "window.gameProbe={online:()=>room.online,place:label=>occupy(seats.find(s=>s.label===label),true),speak:()=>room.voice.setMode('open'),level:()=>room.voice.localLevel()};";
for(const privacy of [false,true]) test('receive '+privacy,{timeout:150000},async t=>{
  if(!playwright || !existsSync(executable))return t.skip('Requires Playwright and CHROME_BIN');
  const tmp=await mkdtemp(path.join(tmpdir(),'guansai-prop-room-'));
  t.after(()=>rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:150}));
  const socket=createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(r=>socket.close(r));
  const origin='http://127.0.0.1:'+port, id='76124903', password='local-only-test';
  const server=spawn(process.execPath,[fileURLToPath(new URL('room.mjs',import.meta.url))],{
    env:isolatedRoomEnv({ROOM_PORT:String(port),ROOM_ID:id,ROOM_DATA_DIR:tmp,ROOM_PASSWORD:password}),
    windowsHide:true,stdio:['ignore','pipe','inherit']
  });
  t.after(async()=>{if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}});
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Test room startup failed');})]);
  const browser=await playwright.chromium.launch({executablePath:executable,args:[
    '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
    ...browserGraphics,
    '--disable-background-networking',
    '--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows'
  ]});
  t.after(()=>browser.close());
  async function join(name){
    const ctx=await browser.newContext({viewport:{width:890,height:620}});
    await ctx.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(outsideViewerFixture(u,origin))return route.abort();
      if(!['game.js','voice.js'].includes(u.pathname.split('/').pop()))return route.continue();
      const response=await route.fetch();
      let body=await response.text();
      if(u.pathname.endsWith('voice.js')) body=body.replace('peer.audio = { direct', 'const check = context.createAnalyser(); (pan || userGain).connect(check); window.measure = () => {const samples=new Float32Array(check.fftSize);check.getFloatTimeDomainData(samples);return {rms:Math.sqrt(samples.reduce((s,x)=>s+x*x,0)/samples.length),direct:direct.gain.value,pcm:pcm.gain.value,usingPcm:peer.usingPcm,connection:peer.pc?.connectionState,gain:volume.gain.value};}; peer.audio = { direct');
      else body=body.replace('Math.min(scale, maxBufferSide','Math.min(.45, scale, maxBufferSide')
        .replace('window.cinemaSettings.subscribe(applyFrameSettings);',placement+'\nwindow.cinemaSettings.subscribe(applyFrameSettings);');
      await route.fulfill({response,body});
    });
    const page=await ctx.newPage(), errors=[];
    page.designFrames=[];
    page.on('websocket',ws=>{
      for(const event of ['framesent','framereceived'])ws.on(event,({payload})=>{
        if(typeof payload!=='string' || !payload.startsWith('{'))return;
        const m=JSON.parse(payload);
        if(m.type==='prop-design')page.designFrames.push([event,m.design.art.length,createHash('sha256').update(m.design.art).digest('hex')]);
      });
    });
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/r/'+id+'/',{waitUntil:'domcontentloaded'});
    try { await page.waitForFunction(()=>!!window.gameProbe,{},{timeout:20000}); }
    catch(e){throw Error('Missing game probe: '+errors.join(' | ')+' '+await page.locator('#failure').textContent());}
    await page.locator('#room-dialog[open]').waitFor();
    await page.fill('#room-name-input',name);
    await page.fill('#room-password',password);
    await page.selectOption('#room-team','NAVI');
    await page.locator('#room-hide-ip').setChecked(privacy); await page.click('#join-room');
    await page.waitForFunction(()=>{
      const skip=document.getElementById('room-skip-mic');if(!skip.hidden)skip.click();
      return gameProbe.online();
    },{},{timeout:18000,polling:150}).catch(async e=>{
      throw Error(name+' admission: '+await page.locator('#room-message').textContent()+' '+errors.join(',')+' '+e.message);
    });
    return page;
  }
  const a=await join('Speaker'), b=await join('Listener');
  await a.evaluate(()=>gameProbe.place('G18'));await b.evaluate(()=>gameProbe.place('G19'));
  await a.evaluate(()=>gameProbe.speak());
  let observed;
  try {
    await b.waitForFunction(usePcm=>{const s=window.measure?.();return s?.rms>.0005 && s.usingPcm===usePcm;},privacy,{timeout:18000,polling:50});
    observed=await b.evaluate(()=>measure());console.log('receiver',privacy,observed);
  } catch(error){
    throw Error('Receiver '+JSON.stringify(await b.evaluate(()=>window.measure?.()))+' speaker '+JSON.stringify(await a.evaluate(()=>[gameProbe.level(),document.querySelector('#voice-status')?.textContent]))+' '+error.message);
  }
});
