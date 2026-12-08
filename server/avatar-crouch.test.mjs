import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

async function loadAvatar(plan, withBoards=false) {
  const require=createRequire(import.meta.url);
  const THREE=require('../vendor/three.min.js');
  const bytes=await readFile(new URL('../assets/cinema/semibot.bin',import.meta.url));
  const source=await readFile(new URL('../avatar.js',import.meta.url),'utf8');
  const window={};
  const api={...THREE,TextureLoader:class { load(){return new THREE.Texture();} }};
  if (withBoards) {
    const gear=await readFile(new URL('../gear-model.js',import.meta.url),'utf8');
    const props=await readFile(new URL('../spectator-props.js',import.meta.url),'utf8');
    const load=async file=>new Response(await readFile(new URL('../'+file,import.meta.url)));
    new Function('THREE','window','fetch',gear)(api,window,load);
    const ctx={fillRect(){},fillText(){},measureText(){return {width:20};}};
    const doc={createElement(){return {getContext(){return ctx;}};}};
    new Function('THREE','window','document',props)(api,window,doc);
  }
  new Function('THREE','window','fetch',source)(api,window,async()=>new Response(bytes));
  const avatar=window.createAvatar(plan);
  await avatar.ready;
  return {avatar,THREE,window};
}

test('stock semibot retracts to its cap and restores its standing pose', async () => {
  const {avatar,THREE}=await loadAvatar({spectatorScale:1/.81});
  function sample(crouch){
    avatar.pose({crouch});
    avatar.root.updateMatrixWorld(true);
    const box=new THREE.Box3().setFromObject(avatar.root,true);
    const eye=avatar.getEyeLocal(new THREE.Vector3()).y;
    const camera=avatar.getCameraEyeLocal(new THREE.Vector3()).y;
    assert.ok(Math.abs(eye-camera)<.001,'neutral face and camera follow the same transition');
    return box;
  }
  const standing=sample(0);
  const halfway=sample(.5);
  const crouched=sample(1);
  assert.ok(standing.max.y>1.72);
  assert.ok(halfway.max.y>crouched.max.y && halfway.max.y<standing.max.y);
  assert.ok(crouched.max.y>.49 && crouched.max.y<.51);
  assert.ok(Math.abs(crouched.min.y)<.002,'feet stay on the floor');
  assert.ok(crouched.max.x-crouched.min.x>.52,'hands project past the stock cap');
  assert.deepEqual(sample(0),standing);
  avatar.dispose();
});

test('both moving boards clear the real top hat from either camera', async () => {
  const {avatar,THREE,window}=await loadAvatar({spectatorScale:2/3},true);
  const loadHat=window.cinemaGear.create('top-hat');
  await loadHat.ready;
  assert.ok(loadHat.root.children.length);
  loadHat.dispose();
  avatar.setGear({head:'top-hat'});
  await Promise.resolve();
  const hat=avatar.root.getObjectByName('gear:top-hat');
  assert.ok(hat.children.length);
  const relative=new THREE.Matrix4(), inverse=new THREE.Matrix4(), tri=new THREE.Triangle();
  const vertices=[], clearance=.025;
  for (const firstPerson of [false,true]) {
    avatar.setFirstPerson(firstPerson);
    for (const item of ['lightboard','artboard']) {
      for (const stance of [{},{seated:1},{crouch:1},{seated:.5},{speed:2.4,turn:1}]) {
        for (let i=0;i<150;i++) {
          const time=i/60, raised=i>=10 && i<112;
          avatar.pose({...stance,time,raised,item,stride:time*6,headTurn:Math.sin(time*4),speech:1},1/60);
          avatar.root.updateMatrixWorld(true);
          const propRoot=avatar.root.getObjectByName('spectator-'+item);
          if (firstPerson) {
            assert.equal(propRoot.parent.visible,false,
              'third-person '+item+' socket stays hidden in first person');
            continue;
          }
          const board=propRoot.getObjectByName('board-casing') || propRoot.children[0].children[0];
          if (!board.geometry.boundingBox) board.geometry.computeBoundingBox();
          const scale=new THREE.Vector3().setFromMatrixScale(board.matrixWorld);
          const padded=board.geometry.boundingBox.clone().expandByScalar(clearance/scale.x);
          inverse.copy(board.matrixWorld).invert();
          for (const part of hat.children) {
            relative.multiplyMatrices(inverse,part.matrixWorld);
            const {position}=part.geometry.attributes;
            for (let v=0;v<position.count;v++) {
              vertices[v] ??= new THREE.Vector3();
              vertices[v].fromBufferAttribute(position,v).applyMatrix4(relative);
            }
            const indices=part.geometry.index?.array;
            const limit=indices ? indices.length : position.count;
            for(let k=0;k<limit;k+=3) {
              const a=indices ? indices[k] : k;
              const b=indices ? indices[k+1] : k+1;
              const c=indices ? indices[k+2] : k+2;
              tri.set(vertices[a],vertices[b],vertices[c]);
              assert.ok(!padded.intersectsTriangle(tri),
                item+' hat clearance at t='+time+' firstPerson='+firstPerson+' '+JSON.stringify(stance));
            }
          }
        }
      }
    }
  }
  avatar.dispose();
});

test('ticket presentation follows the body heading and stays in front of the first-person lens',async()=>{
  const {avatar,THREE}=await loadAvatar({spectatorScale:2/3});
  const socket=avatar.ticketSocket;
  avatar.root.rotation.y=1.8;
  const direction=new THREE.Vector3();
  const heading=avatar.root.getWorldDirection(new THREE.Vector3());
  for(const stance of [{},{seated:1},{crouch:1},{speed:1,stride:1,turn:-1,headTurn:1,cheer:.5}]) {
    avatar.pose({...stance,ticketShow:1});
    const camera=avatar.getCameraEyeLocal(new THREE.Vector3());
    camera.z+=.09*2/3;
    assert.ok(socket.position.z-camera.z>.045*2/3,'paper clears the near plane');
    socket.getWorldDirection(direction);
    assert.ok(direction.y > .55,'paper tilts up towards the seated reader');
    assert.ok(direction.setY(0).normalize().dot(heading)>.999,'front print follows the body heading');
    avatar.pose({...stance,ticketInspect:1});
    assert.ok(socket.getWorldDirection(direction).dot(heading)<-.95,'front print faces its owner');
    assert.ok(Math.abs(socket.position.y-camera.y)<.11,'held at eye level');
  }
  avatar.dispose();
});

test('first-person ticket inspect keeps 3D right arm relaxed out of view while right-click show still raises it',async()=>{
  const {avatar,THREE}=await loadAvatar({spectatorScale:2/3});
  avatar.setFirstPerson(true);
  avatar.root.rotation.y=1.8;
  const claw=avatar.pingParts.get(492);
  assert.ok(claw,'right-hand claw mesh is registered');
  const direction=new THREE.Vector3();
  const heading=avatar.root.getWorldDirection(new THREE.Vector3());
  const idlePos=new THREE.Vector3();
  const inspectPos=new THREE.Vector3();
  const camera=new THREE.Vector3();
  for(const stance of [{},{seated:1},{crouch:1},{speed:1,stride:1,turn:-1,headTurn:1}]) {
    avatar.pose({...stance,heldTicket:1});
    avatar.root.updateMatrixWorld(true);
    claw.getWorldPosition(idlePos);

    avatar.pose({...stance,heldTicket:1,ticketInspect:1});
    avatar.root.updateMatrixWorld(true);
    claw.getWorldPosition(inspectPos);
    avatar.getCameraEyeLocal(camera);
    assert.ok(inspectPos.distanceTo(idlePos)<1e-4,
      '3D right hand stays in its relaxed rest pose during first-person inspect '+JSON.stringify(stance));
    if(!stance.crouch) {
      assert.ok(inspectPos.y<camera.y-.15,
        '3D right hand stays well below eye level during first-person inspect '+JSON.stringify(stance));
    }

    avatar.pose({...stance,heldTicket:1,ticketShow:1});
    avatar.root.updateMatrixWorld(true);
    camera.z+=.09*2/3;
    assert.ok(avatar.ticketSocket.position.z-camera.z>.045*2/3,'right-click show clears near plane');
    avatar.ticketSocket.getWorldDirection(direction);
    assert.ok(direction.y>.55,'right-click show tilts paper up towards seated reader');
    assert.ok(direction.setY(0).normalize().dot(heading)>.999,'right-click show follows body heading');
  }
  avatar.dispose();
});
