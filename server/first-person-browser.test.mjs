import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http'; import {readFile} from 'node:fs/promises';

test('first-person camera stays level on flat ground and crosses steps smoothly', {timeout:90000},async t=>{
  const exe=process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if(!existsSync(exe)){t.skip('Set CHROME_BIN to a Chromium browser');return;}
  const tmp=await realpath(os.tmpdir());
  const profile=await mkdtemp(path.join(tmp,'guansai-first-person-'));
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
    if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('guansai-first-person-'))
      await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:180});
  });
  const {targetId}=await call('Target.createTarget',{url:'about:blank'},null);
  session=(await call('Target.attachToTarget',{targetId,flatten:true},null)).sessionId;
  async function run(fn,args=[]){
    const r=await call('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  // Instrument only the served test document. Drive the real camera, player
  // controller and Three.js scene with a deterministic clock and keyboard input.
  const root=new URL('../',import.meta.url);
  const server=http.createServer(async(req,res)=>{
    try {
      let name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
      if(!/^(?:[\w.-]+|(?:assets|vendor)\/[\w./-]+)$/.test(name)||name.includes('..')){res.writeHead(404).end();return;}
      let body=await readFile(new URL(name,root));
      if(name==='game.js') body=body.toString().replace('window.cinemaSettings.subscribe(applyFrameSettings);',
        `window.probe = {
          place(x,z,direction=0) {
            phase = 'free'; seat = null; sitBlend = 0;
            motion.reset(); crouch = jumpHeight = 0;
            pos.set(x,z); yaw = aimYaw = firstYaw = direction; firstPitch = 0;
            tick(1/120); updateCamera(0,true);
          },
          look(pitch, direction = firstYaw) {firstPitch = pitch; firstYaw = direction;},
          frames(count) {
            const frames = [];
            for (let i=0;i<count;i++) {
              tick(1/120);
              camera.getWorldDirection(aim);
              frames.push({
                x:pos.x,z:pos.y,ground:floorHeight(pos.x,pos.y),jumpHeight,crouch,
                camera:camera.position.toArray(),aim:aim.toArray(),seated:phase==='sit',
                lensGround:floorHeight(camera.position.x,camera.position.z),
              });
            }
            return frames;
          },
          tread(x, index) {return plan.steps[index].frontZAt(x);},
          apron(x) {return plan.apronZ(x);},
          aimedSeat() {
            const target = layout.nearest(pos);
            const from = layout.anchor(target, .75);
            this.place(from.x,from.y,target.yaw+Math.PI);
            firstPitch = Math.atan2(target.baseY+.67-camera.position.y,
              Math.hypot(target.x-camera.position.x,target.z-camera.position.z));
            this.frames(1);
            return [target.label,seatUnderAim()?.label];
          },
          async seesBody() {
            await avatar.ready;
            const frustum = new THREE.Frustum().setFromProjectionMatrix(
              new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
            avatar.root.updateMatrixWorld(true);
            let visible = 0;
            avatar.root.traverseVisible(object => {
              if (object.isMesh && frustum.intersectsObject(object)) visible++;
            });
            return visible;
          },
        };`);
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
  const key=async(code,key,down,modifiers=0)=>call('Input.dispatchKeyEvent',{type:down?'rawKeyDown':'keyUp',code,key,modifiers});


  const frames = n => run(n => probe.frames(n), [n]);
  const place = (x,z,direction=0) => run((...args) => probe.place(...args), [x,z,direction]);
  const motion = async (code, letter, n, modifiers = 0) => {
    await key(code,letter,true,modifiers);
    const samples = await frames(n);
    await key(code,letter,false,modifiers);
    return samples;
  };
  assert.ok((await frames(1))[0].seated);
  const span = values => Math.max(...values) - Math.min(...values);
  const largestHeightStep = samples => Math.max(...samples.slice(1)
    .map((frame,i) => Math.abs(frame.camera[1]-samples[i].camera[1])));
  function flatMetrics(samples) {
    const first = samples[0], last = samples.at(-1);
    const height = span(samples.map(p=>p.camera[1]));
    const horizontal = Math.max(span(samples.map(p=>p.camera[0]-p.x)), span(samples.map(p=>p.camera[2]-p.z)));
    assert.equal(span(samples.map(p=>p.ground)), 0, 'flat route');
    assert.ok(height < .004, 'vertical fluctuation: ' + height);
    assert.ok(horizontal < .002, 'horizontal fluctuation relative to the player: ' + horizontal);
    return {height,horizontal,distance:Math.hypot(last.x-first.x,last.z-first.z)};
  }
  await place(0,0);
  const standing = (await frames(1))[0];
  const walking = flatMetrics((await motion('KeyA','a',120)).slice(30));
  assert.ok(walking.distance > 1);

  await place(0,-1);
  await run(() => probe.look(0,1.1));
  await frames(20);
  const afterTurn = flatMetrics(await motion('KeyW','w',70));
  assert.ok(afterTurn.distance > .9);

  await place(0,0);
  await key('ShiftLeft','Shift',true,8);
  const sprinting = flatMetrics((await motion('KeyA','a',120,8)).slice(30));
  await key('ShiftLeft','Shift',false);
  assert.ok(sprinting.distance > walking.distance * 1.3);

  await place(0,0);
  await key('ControlLeft','Control',true,2);
  const descending = await frames(90);
  const crouched = descending.at(-1);
  assert.ok(crouched.crouch > .99 && standing.camera[1]-crouched.camera[1] > .60);
  assert.ok(largestHeightStep(descending) < .06, 'maximum crouch frame drop: ' + largestHeightStep(descending));
  assert.ok(descending.every((frame,i) => i===0 || frame.camera[1]<=descending[i-1].camera[1]+1e-6));
  const crouchWalking = flatMetrics((await motion('KeyA','a',120,2)).slice(30));
  assert.ok(crouchWalking.distance > .40 && crouchWalking.distance < walking.distance);
  await key('ControlLeft','Control',false);
  const rising = await frames(90);
  assert.ok(largestHeightStep(rising) < .06, 'maximum stand frame rise: ' + largestHeightStep(rising));
  assert.ok(rising.every((frame,i) => i===0 || frame.camera[1]>=rising[i-1].camera[1]-1e-6));
  assert.ok(Math.abs(rising.at(-1).camera[1]-standing.camera[1]) < .002);

  const tread = await run(() => probe.tread(4.5,3));
  await place(4.5,tread-.35);
  const stairs = await motion('KeyW','w',75);
  const settled = (await frames(55)).at(-1);
  assert.ok(stairs.at(-1).ground-stairs[0].ground >= .138, 'reproduces an actual tread crossing');
  assert.ok(largestHeightStep(stairs) < .04, 'smoothly absorbs a 13.9 cm step');
  assert.ok(Math.abs(settled.camera[1]-settled.ground-standing.camera[1]+standing.ground) < .002);

  const apron = await run(() => probe.apron(11));
  await place(11,apron+.22,Math.PI);
  await key('ControlLeft','Control',true,2);
  await frames(90);
  const upCrouched = await motion('KeyW','w',115,2);
  assert.ok(upCrouched.at(-1).ground-upCrouched[0].ground >= .169, 'ascends a stage step while crouched');
  const downCrouched = await motion('KeyS','s',115,2);
  assert.ok(downCrouched[0].ground-downCrouched.at(-1).ground >= .169, 'descends a stage step while crouched');
  assert.ok([...upCrouched,...downCrouched].every(p=>p.camera[1]-p.lensGround >= .059), 'crouched lens stays above the step');
  const largestCrouchingStairFrame = Math.max(largestHeightStep(upCrouched),largestHeightStep(downCrouched));
  assert.ok(largestCrouchingStairFrame < .04, 'maximum crouched stair frame change: ' + largestCrouchingStairFrame);
  await key('ControlLeft','Control',false);

  await place(0,0);
  await key('Space',' ',true);
  await key('Space',' ',false);
  const jumping = await frames(120);
  assert.ok(Math.max(...jumping.map(p=>p.jumpHeight)) > .5);
  assert.ok(jumping.every(p=>Math.abs(p.camera[1]-standing.camera[1]-p.jumpHeight) < .002));

  await run(() => probe.look(-1.36));
  const down = (await frames(1))[0];
  assert.ok(Math.abs(down.aim[1]-Math.sin(-1.36)) < 1e-6);
  assert.ok(down.camera[2]-standing.camera[2] > .20);
  assert.ok((await run(() => probe.seesBody())) > 0, 'looking down keeps avatar geometry within the frustum');
  await place(4.5,tread-.35);
  const [expectedSeat,aimedSeat] = await run(() => probe.aimedSeat());
  assert.equal(aimedSeat,expectedSeat);
  t.diagnostic(JSON.stringify({walking,afterTurn,sprinting,crouchWalking,drop:standing.camera[1]-crouched.camera[1],
    largestTreadFrame:largestHeightStep(stairs),largestCrouchingStairFrame,
    jumpApex:Math.max(...jumping.map(p=>p.jumpHeight)),aimedSeat}));
});
