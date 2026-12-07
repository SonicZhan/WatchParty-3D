import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../movement.js';
const scale=2/3, tick=1/120;
const forward={x:0,z:1}, idle={x:0,z:0};
function arena(fps=120, terrain=()=>0) {
  let x=0,z=0,state;
  const motion=CinemaMovement.create(scale);
  function advance(input=idle) {
    state=motion.advance(1/fps,input,(dx,dz,clearance)=>{
      const from=terrain(x,z),wallZ=terrain(x+dx,z+dz)>from+clearance+1e-6;
      x+=dx;
      if(!wallZ) z+=dz;
      return {wallZ,rise:terrain(x,z)-from};
    });
    return state;
  }
  return {advance,jump:motion.queueJump,get x(){return x},get z(){return z},get state(){return state}};
}
function run(fps,crouch=false) {
  const room=arena(fps);
  for(let i=0;i<fps;i++) room.advance({...forward,crouch});
  room.jump();
  let apex=0,landing=0;
  for(let i=1;i<=fps*1.5;i++){
    const s=room.advance({...forward,crouch});
    apex=Math.max(apex,s.height);
    if(apex>0 && !landing && s.jump<0) landing=i/fps;
  }
  return {distance:room.z,apex,landing,crouch:room.state.crouch};
}
test('tapped jump progresses independently of rendering frequency and holding crouch tucks feet',()=>{
  const base=run(120), duck=run(120,true);
  for (const fps of [30,60,144,240]) {
    const result=run(fps);
    assert.ok(Math.abs(result.distance-base.distance)<1e-8);
    assert.ok(Math.abs(result.apex-base.apex)<.002);
    assert.ok(Math.abs(result.landing-base.landing)<=1/fps+tick);
  }
  assert.ok(duck.apex>base.apex+.15 && duck.crouch>.99);
  console.log({base,duck});
});
function chain(timed){
  const room=arena();
  for(let i=0;i<120;i++)room.advance(forward);
  const initial=room.state.speed;
  room.jump();
  let theta=Math.PI/2,peak=0,queued=false,landed=false,afterLand=0;
  for(let i=0;i<140;i++){
    const control={x:Math.sin(theta),z:Math.cos(theta)};
    const s=room.advance(landed?idle:control);
    peak=Math.max(peak,s.speed);
    theta+=.008;
    if(!landed && !queued && timed && s.jump>.88){ room.jump(); queued=true; }
    if(s.landing>0 && !landed) landed=true;
    if(landed && ++afterLand>=13) break;
  }
  if(!timed)room.jump();
  const end=room.advance(idle);
  return {initial,peak,retained:end.speed,jump:end.jump};
}
test('mouse-steered side input adds airspeed and a timed second tap avoids landing friction',()=>{
  const timed=chain(true),missed=chain(false);
  assert.ok(timed.peak>timed.initial*1.08);
  assert.ok(timed.jump>=0 && missed.jump>=0);
  assert.ok(timed.retained>missed.retained*1.5);
  console.log({timed,missed});
});
test('hold sprint raises ground speed, releases smoothly, and yields to crouching',()=>{
  const room=arena();
  const hold=input=>{
    for(let i=0;i<120;i++)room.advance(input);
    return room.state.speed/scale;
  };
  assert.ok(Math.abs(hold(forward)-3.45)<1e-8);
  assert.ok(Math.abs(hold({...forward,sprint:true})-5.45)<1e-8);
  const released=room.advance(forward).speed/scale;
  assert.ok(released<5.45 && released>3.45);
  assert.ok(Math.abs(hold(forward)-3.45)<1e-8);
  assert.ok(Math.abs(hold({...forward,crouch:true,sprint:true})-1.55)<1e-5);
});
test('sprinting carries momentum into a jump without boosting airborne acceleration',()=>{
  const held=arena(), released=arena();
  for(const room of [held,released]) {
    for(let i=0;i<120;i++)room.advance({...forward,sprint:true});
    room.jump();
  }
  for(let i=0;i<60;i++) {
    const direction={x:Math.cos(i*.008),z:-Math.sin(i*.008)};
    const a=held.advance({...direction,sprint:true});
    const b=released.advance(direction);
    assert.deepEqual(a,b);
    assert.ok(a.jump>=0 && a.speed<=7.8*scale+1e-8);
  }
  assert.ok(held.state.speed>=5.45*scale);
});

test('pace scaling applies to walking, sprinting and crouching',()=>{
  for (const stance of [{}, {sprint:true}, {crouch:true}]) {
    const normal=arena(), slower=arena();
    for(let i=0;i<180;i++) {
      normal.advance({...forward,...stance});
      slower.advance({...forward,...stance,paceScale:.8});
    }
    assert.ok(Math.abs(slower.state.speed/normal.state.speed-.8)<1e-6);
  }
});
test('steps, airborne ledges, and dropped floors resolve against actual terrain',()=>{
  const room=arena(120,(x,z)=>z<.5 ? 0 : z<1 ? .17 : -.25);
  let fell=false;
  for(let i=0;i<240;i++){const s=room.advance(forward);if(room.z>1 && s.height>.25)fell=true;}
  assert.ok(room.z>2 && fell && room.state.jump<0);
  const ledge=arena(120,(x,z)=>z>.5?.70:0);
  for(let i=0;i<120;i++)ledge.advance(forward);
  assert.ok(ledge.z<.5);
  ledge.jump();
  for(let i=0;i<120;i++)ledge.advance({...forward,crouch:true});
  assert.ok(ledge.z>.5 && ledge.state.jump<0);
});

test('a crouched descent falls from the old floor without a jump tuck',()=>{
  const drop=.17;
  const room=arena(120,(x,z)=>z<.5 ? drop : 0);
  let fell=false;
  for(let i=0;i<180;i++){
    const state=room.advance({...forward,crouch:true});
    if(room.z<.5) continue;
    fell ||= state.jump>=0;
    assert.ok(state.height<=drop+1e-8);
  }
  assert.ok(fell && room.state.jump<0);
});

test('stock avatar bends its original limb geometry and keeps crouching feet on the floor',async()=>{
  const {createRequire}=await import('node:module');
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const three=createRequire(import.meta.url)('../vendor/three.min.js');
  const THREE={...three,TextureLoader:class {load(){return new three.Texture();}}};
  const model=await readFile(new URL('../assets/cinema/semibot.bin',import.meta.url));
  const page={window:{},THREE,console,TextDecoder,fetch:async()=>({ok:true,arrayBuffer:async()=>model.buffer.slice(model.byteOffset,model.byteOffset+model.length)})};
  runInNewContext(await readFile(new URL('../avatar.js',import.meta.url),'utf8'),page);
  const avatar=page.window.createAvatar();
  await avatar.ready;
  function measure(duck){
    avatar.pose({crouch:duck},1/60);
    const eye=avatar.getEyeLocal(new THREE.Vector3());
    const foot=new THREE.Box3().setFromObject(avatar.root,true).min.y;
    return {eye:eye.y,foot};
  }
  const stand=measure(0),duck=measure(1);
  assert.ok(duck.eye<stand.eye-.13);
  assert.ok(Math.abs(duck.foot)<.02);
  let knees=0;avatar.root.traverse(o=>{if(o.rotation.x>2 && o.children.some(c=>c.isMesh))knees++;});
  assert.equal(knees,2);
  console.log({stand,duck});
  avatar.dispose();
});

test('coyote time allows jumping briefly after stepping off a ledge and expires cleanly',()=>{
  const drop=.85;
  const early=arena(120,(x,z)=>z<.5?drop:0);
  const late=arena(120,(x,z)=>z<.5?drop:0);
  const stepUntilAir=room=>{
    for(let i=0;i<120;i++){
      const s=room.advance(forward);
      if(!s.grounded) return i;
    }
    assert.fail('never stepped off drop');
  };
  stepUntilAir(early);
  for(let i=0;i<10;i++) early.advance(forward); // ~83ms (< 120ms coyote window)
  early.jump();
  const jumped=early.advance(forward);
  assert.equal(jumped.tookOff,true);
  assert.ok(jumped.vy>2.5);

  stepUntilAir(late);
  for(let i=0;i<22;i++) late.advance(forward); // ~183ms (> 120ms coyote window, still falling)
  assert.equal(late.state.grounded,false);
  late.jump();
  const missed=late.advance(forward);
  assert.equal(missed.tookOff,false);
  assert.ok(missed.vy<=0);
});

test('generous jump buffer triggers immediate hop upon landing',()=>{
  const room=arena(120);
  room.jump();
  let landedTick=-1;
  for(let i=1;i<=120;i++){
    const s=room.advance(forward);
    if(landedTick<0 && s.landing>0){
      landedTick=i;
      break;
    }
  }
  assert.ok(landedTick>0);
  // Already queue ~120ms earlier by testing pre-landing jump buffer explicitly:
  const buf=arena(120);
  buf.jump();
  buf.advance(forward);
  let tookOffSecond=false;
  for(let i=2;i<=landedTick+3;i++){
    if(i===landedTick-14) buf.jump(); // 14 ticks (~117ms) before landing
    const s=buf.advance(forward);
    if(s.tookOff) tookOffSecond=true;
  }
  assert.ok(tookOffSecond);
});

test('asymmetric jump arc is snappy and descends faster than it rises',()=>{
  const base=run(120), duck=run(120,true);
  assert.ok(base.landing<0.78,'expected smooth air time < 0.78s, got '+base.landing);
  assert.ok(base.apex>=0.94 && duck.apex>=1.12,'expected +10% jump apex >=0.94 / >=1.12, got '+base.apex+' / '+duck.apex);
  const room=arena(120);
  room.jump();
  let peakTick=0, prevH=0, landTick=0;
  for(let i=1;i<=120;i++){
    const s=room.advance(forward);
    if(s.height>=prevH){ prevH=s.height; peakTick=i; }
    if(s.landing>0){ landTick=i; break; }
  }
  const riseTicks=peakTick, fallTicks=landTick-peakTick;
  assert.ok(fallTicks<riseTicks,'fall ('+fallTicks+') should be faster than rise ('+riseTicks+')');
});

test('counter-strafing reverses direction sharply compared to coasting',()=>{
  const coast=arena(120), counter=arena(120);
  for(const r of [coast,counter]) for(let i=0;i<120;i++) r.advance({...forward,sprint:true});
  for(let i=0;i<12;i++){
    coast.advance(idle);
    counter.advance({x:0,z:-1});
  }
  assert.ok(counter.state.vz<coast.state.vz-1.0);
});

test('takeoff and landing emit reliable telemetry',()=>{
  const room=arena(120);
  room.jump();
  const first=room.advance(forward);
  assert.equal(first.tookOff,true);
  assert.equal(first.grounded,false);
  let impact=0;
  for(let i=0;i<120;i++){
    const s=room.advance(forward);
    if(s.landing>0){ impact=s.landing; break; }
  }
  assert.ok(impact>0.2 && impact<=1,'expected positive landing impact, got '+impact);
});
