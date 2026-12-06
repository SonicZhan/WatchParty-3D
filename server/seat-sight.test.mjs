import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const THREE = createRequire(import.meta.url)('../vendor/three.min.js');
const page = {window:{}, THREE};
for (const name of ['auditorium.js','seat-navigation.js']) {
  vm.runInNewContext(readFileSync(new URL('../'+name, import.meta.url),'utf8'),page);
}
const plan = page.window.CINEMA_PLAN;
const nav = page.window.createSeatNavigation(plan);
const seat = plan.seats.find(s => s.label === 'G18');
const pos = nav.anchor(seat);
const eye = new THREE.Vector3(pos.x,seat.baseY+.85,pos.y);
const aim = (s,origin=eye) => new THREE.Vector3(s.x,s.baseY+.42,s.z).sub(origin).normalize();

test('all 156 occupied ticket seats have a walkable approach with room to view the paper', () => {
  const walkspace=page.window.createSeatWalkspace(plan);
  assert.equal(plan.seats.length,156);
  for(const seat of plan.seats) {
    const stand=walkspace.ticketApproach(seat);
    assert.ok(nav.isOpen(stand.x,stand.z),seat.label);
    const dx=stand.x-seat.x,dz=stand.z-seat.z;
    const distance=Math.hypot(dx,dz);
    assert.ok(Math.abs(stand.yaw-Math.atan2(-dx,-dz))<1e-9,seat.label);
    const forward=(dx*Math.sin(seat.yaw)+dz*Math.cos(seat.yaw))/distance;
    assert.ok(forward>Math.cos(50*Math.PI/180),seat.label);
    // A centered ticket projects .34 m toward a viewer whose eye is .26 m
    // ahead of the chair when turned toward it. Height only adds separation.
    assert.ok(distance-.34-.26>.25,seat.label);
  }
});

test('the full 16:9 screen fits the expanded room and the apron is walkable up to the screen', () => {
  const s=plan.screen;
  assert.ok(s.width >= 20 && Math.abs(s.width/s.height-16/9)<1e-8);
  assert.ok(s.width/2 + .9 < plan.halfWidthAt(s.z));
  assert.ok(s.y + s.height/2 + .6 < plan.ceilingAt(s.z));
  for (const x of [0, 4.5, 9]) {
    const front=s.z+plan.screenDepth(x);
    let previous=plan.floorHeight(x,3.2);
    for (let z=3.2; z>front+.105; z-=.025) {
      assert.ok(nav.isOpen(x,z), 'blocked at '+[x,z]);
      const y=plan.floorHeight(x,z);
      assert.ok(Math.abs(y-previous)<=.171);
      previous=y;
    }
    assert.equal(previous,plan.stageHeight);
    assert.equal(nav.isOpen(x,front+.095),false);
  }
  assert.ok(nav.isOpen(0,s.z+.11));
  assert.equal(nav.isOpen(0,s.z),false);
});

test('the screen has a symmetric shallow bow with uniform vertical scale', () => {
  const {screen:s,screenDepth:z}=plan, half=s.width/2;
  assert.equal(z(0),0);
  assert.ok(Math.abs(z(half)-s.sag)<1e-8);
  let developed=0;
  for(let i=1;i<=80;i++){
    const a=-half+(i-1)*s.width/80, b=-half+i*s.width/80;
    assert.equal(z(a),z(-a));
    developed+=Math.hypot(b-a,z(b)-z(a));
  }
  assert.ok(developed>=s.width && developed/s.width<1.001);
});

test('a nearby cushion is picked by sight; looking up or out of reach cannot claim it', () => {
  assert.equal(nav.sightedSeat(pos,eye,aim(seat))?.label,'G18');
  assert.equal(nav.sightedSeat(pos,eye,new THREE.Vector3(0,1,0)),null);
  assert.equal(nav.sightedSeat(new THREE.Vector2(pos.x+5,pos.y),eye,aim(seat)),null);
  const adjacent = plan.seats.find(s=>s.label==='G19');
  assert.equal(nav.sightedSeat(pos,eye,aim(adjacent))?.label,'G19');
});
