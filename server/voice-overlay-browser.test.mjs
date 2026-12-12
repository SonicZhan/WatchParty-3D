import {test} from 'node:test';
import {browserGraphics as graphics,isolatedRoomEnv,outsideViewerFixture} from './fixtures/local-room.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(require.resolve('playwright',{paths:[process.cwd(),process.env.CODEX_MCP_NODE_PATH].filter(Boolean)}));
test('overlay tracks two members and actual microphone state', {timeout:90000},async t=>{
 const data=await mkdtemp(path.join(tmpdir(),'kook-overlay-')); t.after(()=>rm(data,{recursive:true,force:true}));
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const origin='http://127.0.0.1:'+port,id='76124903',password='local-only-test';
 const server=spawn(process.execPath,[fileURLToPath(new URL('room.mjs',import.meta.url))],{env:isolatedRoomEnv({ROOM_PORT:String(port),ROOM_ID:id,ROOM_DATA_DIR:data,ROOM_PASSWORD:password}),windowsHide:true,stdio:['ignore','pipe','inherit']});
 t.after(async()=>{if(server.exitCode===null){const exit=once(server,'exit');server.kill();await exit;}});await once(server.stdout,'data');
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',...graphics,'--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows']}); t.after(()=>browser.close());
 async function join(name){
  const ctx=await browser.newContext({viewport:{width:890,height:620},permissions:['microphone']});
  await ctx.route('**/*',async route=>{const u=new URL(route.request().url());if(outsideViewerFixture(u,origin))return route.abort();if(!u.pathname.endsWith('game.js'))return route.continue();const response=await route.fetch();let body=await response.text();body=body.replace('Math.min(scale, maxBufferSide','Math.min(.3, scale, maxBufferSide').replace('window.cinemaSettings.subscribe(applyFrameSettings);','window.gameProbe={online:()=>room.online};\nwindow.cinemaSettings.subscribe(applyFrameSettings);');await route.fulfill({response,body});});
  const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/r/'+id+'/',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>!!window.gameProbe,{},{timeout:20000});await page.locator('#room-dialog[open]').waitFor();await page.fill('#room-name-input',name);await page.fill('#room-password',password);await page.selectOption('#room-team','NAVI');await page.click('#join-room');await page.waitForFunction(()=>{const skip=document.getElementById('room-skip-mic');if(!skip.hidden)skip.click();return gameProbe.online();},{},{timeout:20000});assert.deepEqual(errors,[]);return {page,ctx,errors};
 }
 const a=await join('SonicZhan'), b=await join('Test Viewer');
 const row=(p,name)=>p.page.locator('.voice-overlay-row').filter({hasText:name});
 await row(b,'SonicZhan').waitFor();await b.page.waitForFunction(()=>[...document.querySelectorAll('.voice-overlay-row')].find(x=>x.textContent.includes('SonicZhan'))?.dataset.status==='muted');
 assert.equal(await row(b,'SonicZhan').locator('.voice-overlay-mute').isVisible(),true);
 assert.equal(await row(b,'SonicZhan').locator('.voice-overlay-avatar').evaluate(e=>e.getBoundingClientRect().width),16);
 await b.page.setViewportSize({width:1920,height:1080});
 assert.equal(await row(b,'SonicZhan').locator('.voice-overlay-avatar').evaluate(e=>e.getBoundingClientRect().width),28);
 await b.page.setViewportSize({width:890,height:620});
 await b.page.locator('#game').focus();
 await b.page.keyboard.press('g');
 assert.equal(await row(b,'SonicZhan').isVisible(),false);
 await b.page.keyboard.press('g');
 assert.equal(await row(b,'SonicZhan').isVisible(),true);
 await a.page.locator('#game').focus();
 await a.page.keyboard.press('F2');
 await a.page.locator('#settings-tab-audio').click();
 await a.page.selectOption('#voice-mode','open');
 await b.page.waitForFunction(()=>[...document.querySelectorAll('.voice-overlay-row')].find(x=>x.textContent.includes('SonicZhan'))?.dataset.status==='silent',{},{timeout:12000});
 assert.equal(await row(b,'SonicZhan').locator('.voice-overlay-mute').isVisible(),false);
 assert.equal(await row(b,'SonicZhan').evaluate(e=>getComputedStyle(e).opacity),'0.24');
 await b.page.screenshot({path:path.join(data,'overlay-test.png')});
 await a.page.selectOption('#voice-mode','off');
 await b.page.waitForFunction(()=>[...document.querySelectorAll('.voice-overlay-row')].find(x=>x.textContent.includes('SonicZhan'))?.dataset.status==='muted');
 const c=await join('Late Viewer');await c.page.waitForFunction(()=>[...document.querySelectorAll('.voice-overlay-row')].find(x=>x.textContent.includes('SonicZhan'))?.dataset.status==='muted');
 await a.ctx.close();await b.page.waitForFunction(()=>![...document.querySelectorAll('.voice-overlay-row')].some(x=>x.textContent.includes('SonicZhan')));
 assert.deepEqual(b.errors,[]);assert.deepEqual(c.errors,[]);
});




