import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http'; import {readFile} from 'node:fs/promises';

test('browser cinema movement keyboard and pointer input', {timeout:90000},async t=>{
  const exe=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if(!existsSync(exe)){t.skip('Set CHROME_BIN to a Chromium browser');return;}
  const tmp=await realpath(os.tmpdir());
  const profile=await mkdtemp(path.join(tmp,'guansai-movement-test-'));
  const browser=spawn(exe,['--headless=new','--use-angle=swiftshader','--enable-unsafe-swiftshader','--window-size=640,480','--disable-background-networking','--no-first-run',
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
    if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('guansai-movement-test-'))
      await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:180});
  });
  const {targetId}=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId,flatten:true},null)).sessionId;
  async function run(fn,args=[]){
    const r=await call('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  // Expose read-only pose observations and a deterministic game clock in this test document.
  const root=new URL('../',import.meta.url);
  const server=http.createServer(async(req,res)=>{
    try {
      let name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
      if(!/^(?:[\w.-]+|(?:assets|vendor)\/[\w./-]+)$/.test(name)||name.includes('..')){res.writeHead(404).end();return;}
      let body=await readFile(new URL(name,root));
      if(name==='game.js') body=body.toString().replace('window.cinemaSettings.subscribe(applyFrameSettings);', `
        occupy(seats.find(s => s.label === 'G18'), true);
        window.probe = {
          step(count) {
            for (let i = 0; i < count; i++) tick(1 / 120);
            return this.read();
          },
          read() {
            return {
              phase, view, ticketAction, jumpHeight, jumpTime, crouch, headTurn, firstYaw,
              sprint: actionHeld('sprint'), speed: previousHudSpeed,
              x: pos.x, y: avatar.root.position.y, z: pos.y,
            };
          },
          startInRow() {
            const chair = seats.find(s => s.label === 'G18');
            pos.copy(layout.anchor(chair, .50));
            firstYaw = chair.yaw;
            motion.reset();
            return { chair, start: this.step(1) };
          },
        };
      `);
      res.setHeader('content-type',name.endsWith('.js')?'text/javascript':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.css')?'text/css':'application/octet-stream');
      res.end(body);
    }catch{res.writeHead(404).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
  let ready=false;
  for(let i=0;i<100;i++){
    ready=await run(()=>!!window.probe);
    if(ready)break;
    await new Promise(r=>setTimeout(r,150));
  }
  assert.ok(ready,'game startup: '+await run(()=>document.querySelector('#failure')?.textContent));
  const frameControls = () => run(() => [
    document.querySelector('#settings-vsync').checked,
    document.querySelector('#settings-frame-limit').value,
  ]);
  assert.deepEqual(await frameControls(),[true,'0'],'fresh profiles follow the display refresh rate');
  const key=async(code,key,down,modifiers=0)=>call('Input.dispatchKeyEvent',{type:down?'rawKeyDown':'keyUp',code,key,modifiers});
  const step=n=>run(n=>probe.step(n),[n]);
  const seat=await step(1);
  assert.equal(seat.phase,'sit');
  assert.equal(seat.view,'first');
  for(const [keyCode,letter,sign] of [['KeyQ','q',1],['KeyE','e',-1]]){
    await key(keyCode,letter,true);
    const turned=await step(60);
    assert.ok(turned.headTurn*sign>.75);
    assert.equal(turned.phase,'sit');
    await key(keyCode,letter,false);
    await step(60);
  }
  await key('KeyA','a',true);
  const standing=await step(54);
  await key('KeyA','a',false);
  assert.equal(standing.phase,'free');
  await key('ControlLeft','Control',true,2);
  await step(180);
  await run(()=>document.getElementById('cheer').focus({focusVisible:true}));
  await key('Space',' ',true,2);await key('Space',' ',false,2);
  let apex=await step(46);
  assert.ok(apex.crouch>.99 && apex.jumpHeight>1.05,'held Ctrl + Space must jump +10% higher even after a HUD button took focus');
  assert.ok((await step(70)).crouch>.99);
  await run(()=>document.getElementById('game').focus());
  // IME interception during crouch-jump: Process/229 on keydown jumps immediately without waiting for keyup!
  await call('Input.dispatchKeyEvent',{type:'rawKeyDown',code:'',key:'Process',windowsVirtualKeyCode:229,modifiers:2});
  const immediateJump=await step(22);
  assert.ok(immediateJump.jumpTime>=0 && immediateJump.jumpHeight>.55,'Process/229 Ctrl+Space chord must jump immediately on keydown');
  await key('Space',' ',false,2);
  await step(85);
  // Hotbar slots 1/2/3 switch cleanly while moving (W+Shift, ArrowUp, or Ctrl).
  const activeSlot=()=>run(()=>document.querySelector('#ticket-hotbar .item-slot-selected')?.dataset.slot);
  await key('KeyW','w',true);await key('ShiftLeft','Shift',true,8);
  await key('Digit1','1',true,8);await key('Digit1','1',false,8);
  assert.equal(await activeSlot(),'0','Shift+Digit1 switches to slot 1 while sprinting');
  await key('Digit2','2',true,8);await key('Digit2','2',false,8);
  assert.equal(await activeSlot(),'1','Shift+Digit2 switches to slot 2 while sprinting');
  await key('ShiftLeft','Shift',false);await key('KeyW','w',false);
  await key('ArrowUp','ArrowUp',true);
  await key('Digit3','3',true);await key('Digit3','3',false);
  assert.equal(await activeSlot(),'2','Digit3 switches to slot 3 while holding ArrowUp');
  await key('ArrowUp','ArrowUp',false);
  await key('Digit1','1',true,2);await key('Digit1','1',false,2);
  assert.equal(await activeSlot(),'0','Ctrl+Digit1 switches to slot 1 while crouching');
  await key('ControlLeft','Control',false);
  await step(60);
  // Test raw mouse deltas with actual keyboard events, starting in the seat-row aisle.
  await call('Runtime.evaluate',{expression:"document.querySelector('#game').requestPointerLock()",awaitPromise:true,userGesture:true});
  assert.ok(await run(()=>document.pointerLockElement===document.querySelector('#game')));
  await key('Digit9','9',true);await key('Digit9','9',false);
  const mouse = (type, button, buttons) => call('Input.dispatchMouseEvent',{type,button,buttons,x:220,y:180,clickCount:1});
  await mouse('mousePressed','right',2);
  assert.equal((await step(1)).ticketAction,'show');
  await mouse('mousePressed','left',3);
  assert.equal((await step(1)).ticketAction,'inspect');
  await mouse('mouseReleased','left',2);
  assert.equal((await step(1)).ticketAction,'show');
  await mouse('mouseReleased','right',0);
  assert.equal((await step(1)).ticketAction,'idle');
  await key('Space',' ',true);await key('Space',' ',false);
  await key('KeyD','d',true);
  const straight=await step(20);
  let peak=straight.speed,yaw=straight.firstYaw;
  for(let i=0;i<28;i++){
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:220+i*8,y:180});
    const state=await step(2);
    peak=Math.max(peak,state.speed);yaw=state.firstYaw;
  }
  await key('KeyD','d',false);
  t.diagnostic(JSON.stringify({seat,standing,apex,straight,peak,yaw}));
  assert.ok(Math.abs(yaw-straight.firstYaw)>.1);
  assert.ok(peak>straight.speed+.025);

  assert.equal(await run(()=>cinemaSettings.key('sprint')),'ShiftLeft');
  await key('ShiftLeft','Shift',true,8);
  assert.equal((await step(1)).sprint,true);
  await key('ShiftLeft','Shift',false);
  assert.equal((await step(1)).sprint,false);
  await key('ShiftLeft','Shift',true,8);
  await run(()=>cinemaSettings.open());
  assert.equal((await step(1)).sprint,false);
  await key('ShiftLeft','Shift',false);
  await run(()=>[...document.querySelectorAll('.settings-binding')].find(button=>button.textContent.includes('按住疾跑')).click());
  await key('KeyW','w',true);await key('KeyW','w',false);
  assert.match(await run(()=>document.querySelector('#settings-binding-status').textContent),/已用于向前/);
  await key('KeyR','r',true);await key('KeyR','r',false);
  assert.equal(await run(()=>JSON.parse(localStorage.getItem('guansai.settings.v1')).keys.sprint),'KeyR');
  await run(()=>document.querySelector('#settings-dialog').close());
  await key('KeyR','r',true);
  assert.equal((await step(1)).sprint,true);
  await key('KeyR','r',false);
  assert.equal((await step(1)).sprint,false);

  // Begin on G's tread and drive every subsequent move through the normal key handler.
  const {chair, start} = await run(() => probe.startInRow());
  const depthFromChair = ({x, z}) => (x - chair.x) * Math.sin(chair.yaw) + (z - chair.z) * Math.cos(chair.yaw);
  const holdKey = async (code, letter, frames) => {
    await key(code, letter, true);
    await step(frames);
    await key(code, letter, false);
    return step(42);
  };
  const rowWalk = await holdKey('KeyD', 'd', 46);
  assert.ok(Math.hypot(rowWalk.x - start.x, rowWalk.z - start.z) > .55, JSON.stringify({start, rowWalk}));
  assert.ok(Math.abs(rowWalk.y - start.y) < .03 && rowWalk.jumpTime < 0, JSON.stringify(rowWalk));

  await run(() => probe.startInRow());
  const takeOff = async () => {
    await key('Space', ' ', true);
    await key('Space', ' ', false);
  };
  await takeOff();
  const aboveTread = await step(18);
  assert.ok(aboveTread.y > chair.baseY + .35, JSON.stringify(aboveTread));
  const cushion = await holdKey('KeyS', 's', 42);
  assert.ok(cushion.jumpTime < 0 && Math.abs(cushion.y - chair.baseY - .454) < .025,
    JSON.stringify({chair, cushion, depth: depthFromChair(cushion)}));
  const settled = await step(120);
  assert.deepEqual([settled.x, settled.y, settled.z], [cushion.x, cushion.y, cushion.z]);

  await takeOff();
  const aboveBack = await step(25);
  assert.ok(aboveBack.y > chair.baseY + .887, JSON.stringify(aboveBack));
  await key('KeyS', 's', true);
  let back = await step(1);
  for (let i = 0; i < 68; i++) {
    back = await step(1);
    if (back.jumpTime < 0 && Math.abs(back.y - chair.baseY - .887) < .035) break;
  }
  await key('KeyS', 's', false);
  if (back.jumpTime >= 0) back = await step(40);
  assert.ok(back.jumpTime < 0 && Math.abs(back.y - chair.baseY - .887) < .035,
    JSON.stringify({back, depth: depthFromChair(back)}));
  await key('KeyS', 's', true);
  const falling = await step(25);
  await key('KeyS', 's', false);
  assert.ok(falling.jumpTime >= 0 && falling.y < back.y, JSON.stringify(falling));
  const offChair = await step(60);
  assert.ok(offChair.jumpTime < 0 && offChair.y < back.y - .45 && depthFromChair(offChair) < -.30,
    JSON.stringify({offChair, depth: depthFromChair(offChair)}));
  t.diagnostic(JSON.stringify({rowWalkDistance: Math.hypot(rowWalk.x - start.x, rowWalk.z - start.z),
    cushionY: cushion.y, backY: back.y, fallingY: falling.y, offChairY: offChair.y}));

  // Profiles saved before frame limits existed get the same default as a fresh browser.
  async function reloadGame(){
    await run(()=>{ window.probe=null; });
    await call('Page.reload');
    for(let i=0;i<100;i++){
      if(await run(()=>!!window.probe).catch(()=>false)) return;
      await new Promise(r=>setTimeout(r,150));
    }
    assert.fail('reloaded game did not initialize');
  }
  await run(()=>localStorage.setItem('guansai.settings.v1',JSON.stringify({version:3,frameLimit:144,keys:{forward:'ShiftLeft'}})));
  await reloadGame();
  assert.equal(await run(()=>cinemaSettings.key('forward')),'ShiftLeft');
  assert.equal(await run(()=>cinemaSettings.key('sprint')),'ShiftRight');
  assert.deepEqual(await frameControls(),[true,'0'],'migrate the pre-v6 default of 144');
  await run(()=>document.querySelector('#settings-vsync').click());
  for (const fps of [144, 60, 0]) {
    await run(value=>{
      const limit=document.querySelector('#settings-frame-limit');
      limit.value=String(value);
      limit.dispatchEvent(new Event('change'));
    },[fps]);
    await reloadGame();
    assert.deepEqual(await frameControls(),[false,String(fps)]);
  }
  assert.equal(await run(()=>cinemaSettings.key('forward')),'ShiftLeft');
});
