import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const THREE = createRequire(import.meta.url)('../vendor/three.min.js');
const canvasCtx = new Proxy({}, { get: (_, k) => k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {} });
const page = {window:{}, THREE, performance, document:{createElement:()=>({getContext:()=>canvasCtx})}};
for (const name of ['auditorium.js','lounge.js','pings.js'])
  vm.runInNewContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),page);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45,1,0.01,85);
const {screen,seats} = page.buildLounge(scene);
const canvas = {clientWidth:600, clientHeight:600,getBoundingClientRect:()=>({left:100,top:90,width:600,height:600})};
const pings = page.createSurfacePings({scene,camera,surfaces:screen.parent,canvas});
test('render culling retains every in-frustum seat and restores all instances for world queries',()=>{
  const c=new THREE.PerspectiveCamera(79,16/9,.03,85);
  const frustum=new THREE.Frustum(), clip=new THREE.Matrix4(), transform=new THREE.Matrix4(), box=new THREE.Box3();
  const meshes=screen.parent.children.filter(mesh=>mesh.isInstancedMesh && Object.hasOwn(mesh,'onAfterRender'));
  assert.ok(meshes.length);
  scene.updateMatrixWorld(true);
  let omitted=0;
  for(const yaw of [0,.5,1.6,3.14]) {
    c.position.set(0,1.4,5);
    c.lookAt(Math.sin(yaw),1.4,5-Math.cos(yaw)); c.updateMatrixWorld();
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse));
    for(const mesh of meshes){
      const count=mesh.count;
      mesh.onBeforeRender(null,scene,c);
      omitted+=count-mesh.count;
      for(let i=mesh.count;i<count;i++){
        mesh.getMatrixAt(i,transform);
        box.copy(mesh.geometry.boundingBox).applyMatrix4(transform.premultiply(mesh.matrixWorld));
        assert.equal(frustum.intersectsBox(box),false);
      }
      mesh.onAfterRender(); assert.equal(mesh.count,count);
    }
  }
  assert.ok(omitted>0);
});
function look(x,y,z,tx,ty,tz) {
  camera.position.set(x,y,z);
  camera.lookAt(tx,ty,tz);
}
test('actual auditorium screen, floor and instanced chair receive surface hits',()=>{
  const s = screen.position;
  look(s.x,s.y,s.z+2,s.x,s.y,s.z);
  assert.ok(Math.abs(pings.hit().z-s.z)<.001);
  assert.ok(pings.hit(480,390).x>pings.hit(400,390).x);
  assert.equal(pings.hit(10,10),null);
  look(0,4,1,0,0,1);
  assert.ok(Math.abs(pings.hit().y-page.window.CINEMA_PLAN.floorHeight(0,1))<.012);
  const chair=seats.find(s=>s.label==='G18');
  look(chair.x,chair.baseY+1.3,chair.z,chair.x,chair.baseY,chair.z);
  assert.ok(Math.abs(pings.hit().y-chair.baseY-.46)<.055);
  look(0,100,0,0,101,0);
  assert.equal(pings.hit(),null);
});
test('owner caps, independent expiration, fixed anchors, depth test and linear alpha',()=>{
  const point={x:1,y:2,z:3};
  for(const [id,playerId] of [[1,'a'],[2,'a'],[3,'a'],[4,'b'],[5,'a']])
    pings.add({id,playerId,point,remainingMs:id===4?1200:5000},100);
  const visible=()=>scene.children.filter(child=>child.name==='Surface ping');
  assert.equal(visible().length,4);
  pings.update(2600);
  assert.equal(visible().length,3);
  for(const mesh of visible()) {
    assert.equal(mesh.material.depthTest,true);
    assert.equal(mesh.material.uniforms.alpha.value,.5);
    assert.deepEqual(mesh.position.toArray(),[1,2,3]);
  }
  pings.update(5100);
  assert.equal(visible().length,0);
});

test('real avatar hit follows the recipient pose, first-person visibility and departure',async()=>{
  const body = readFileSync(new URL('../assets/cinema/semibot.bin',import.meta.url));
  const context={window:page.window, THREE:{...THREE,TextureLoader:class {load(){return new THREE.Texture();}}},
    TextDecoder,console,fetch:async()=>({ok:true,arrayBuffer:async()=>body.buffer.slice(body.byteOffset,body.byteOffset+body.length)})};
  vm.runInNewContext(readFileSync(new URL('../avatar.js',import.meta.url),'utf8'),context);
  const local=context.window.createAvatar(), peer=context.window.createAvatar();
  await Promise.all([local.ready,peer.ready]);
  const scene=new THREE.Scene(), surfaces=new THREE.Group();
  const camera=new THREE.PerspectiveCamera(45,1,.01,85);
  scene.add(surfaces,local.root,peer.root);
  const people = new Map([['local',local],['peer',peer]]);
  const pings=page.createSurfacePings({scene,surfaces,camera,canvas,avatars:()=>people});
  local.root.position.x=2;
  const eye=peer.getEyeLocal(new THREE.Vector3());
  camera.position.copy(eye); camera.position.z+=1;
  camera.lookAt(eye);
  const point=pings.hit();
  assert.equal(point.target.id,'peer');
  pings.add({id:'body',playerId:'local',point,remainingMs:5000},0);
  const mesh=scene.getObjectByName('Surface ping');
  peer.root.position.set(.7,.1,-.4); peer.root.rotation.y=.4;
  peer.pose({crouch:1,headTurn:.5},.15);
  pings.update(1000);
  const expected=new THREE.Vector3().copy(point.target.local);
  peer.pingParts.get(point.target.part).localToWorld(expected);
  assert.ok(mesh.position.distanceTo(expected)<1e-8);
  assert.ok(mesh.position.distanceTo(point)>.25);
  peer.setFirstPerson(true);
  pings.update(1100); assert.equal(mesh.visible,false);
  peer.setFirstPerson(false);
  pings.update(1200); assert.equal(mesh.visible,true);
  people.delete('peer'); pings.update(1300);
  assert.equal(scene.getObjectByName('Surface ping'),undefined);
});
