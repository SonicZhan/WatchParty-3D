import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import '../movement.js';

const page = {window:{}};
for (const name of ['auditorium.js','seat-navigation.js'])
  vm.runInNewContext(readFileSync(new URL('../'+name,import.meta.url),'utf8'),page);
const plan = page.window.CINEMA_PLAN;
const nav = page.window.createSeatWalkspace(plan);

test('normal jumps land on a cushion and back, then walking over the edge falls',()=>{
  const seat = plan.seats.find(s=>s.label==='G18');
  const x = Math.sin(seat.yaw), z = Math.cos(seat.yaw);
  const pos = {x:seat.x+.51*x,y:seat.z+.51*z};
  const motion = CinemaMovement.create(plan.spectatorScale);
  const height = ()=>nav.surfaceHeight(pos.x,pos.y)-seat.baseY;
  function tick(direction) {
    return motion.advance(1/120,{x:x*direction,z:z*direction},
      (dx,dz,clearance,airborne)=>nav.move(pos,dx,dz,clearance,airborne));
  }
  for(let i=0;i<120;i++) tick(-1);
  assert.ok(Math.abs(height())<1e-5);
  motion.queueJump();
  let landed=false;
  for(let i=0;i<160;i++) {
    const state=tick(-1);
    if(state.jump<0 && Math.abs(height()-plan.cushionTop)<1e-6) landed=true;
  }
  assert.ok(landed);
  motion.queueJump();
  let back=false;
  for(let i=0;i<160;i++) {
    const state=tick(height()>.88 ? 0 : -1);
    if(state.jump<0 && Math.abs(height()-.887)<1e-6) back=true;
  }
  assert.ok(back);
  let falling=false;
  for(let i=0;i<100;i++) {
    const state=tick(1);
    if(height()<.88 && state.height>.05 && state.jump>=0) falling=true;
  }
  assert.ok(falling);
});

test('diagonal movement against an angled chair slides smoothly instead of dead-stopping',()=>{
  // Wing seats have non-zero yaw; brushing into one at an angle should slide laterally along it.
  const wing = plan.seats.find(s=>Math.abs(s.yaw)>0.1);
  assert.ok(wing,'expected angled wing seat');
  const sx = Math.sin(wing.yaw), sz = Math.cos(wing.yaw);
  const start = nav.ticketApproach(wing);
  const pos = {x:start.x,y:start.z};
  const motion = CinemaMovement.create(plan.spectatorScale);
  // Steer diagonally into the chair backrest/front edge so wall sliding engages without climbing.
  const dirX = -sx * 0.72 + sz * 0.69;
  const dirZ = -sz * 0.72 - sx * 0.69;
  let slideCount = 0;
  for(let i=0;i<90;i++) {
    const beforeX = pos.x, beforeY = pos.y;
    const contactState = {blocked:false};
    motion.advance(1/120,{x:dirX,z:dirZ},(dx,dz,clearance,airborne)=>{
      const c = nav.move(pos,dx,dz,clearance,airborne);
      if(c.blocked) contactState.blocked = true;
      return c;
    });
    if(contactState.blocked && Math.hypot(pos.x-beforeX,pos.y-beforeY)>1e-4) slideCount++;
  }
  const travel = Math.hypot(pos.x-start.x,pos.y-start.z);
  assert.ok(slideCount>=10 && travel>0.35,'expected angled chair sliding, got slideCount='+slideCount+' travel='+travel);
});
