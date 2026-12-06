import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {ProgrammeClocks} from './programme-clock.mjs';

test('programme anchors use observed playback, separate video IDs, expiry and membership',()=>{
  let t=1000;const c=new ProgrammeClocks(()=>t);
  const a=c.sample('a','run-a','programme01',630);assert.equal(a.seconds,624);
  t+=1800;const b=c.sample('b','run-b','programme01',645);assert.equal(b.seconds,625.8);
  assert.equal(b.watchers,2);assert.equal(b.roomAligned,false);
  c.sample('a','run-a','programme01',625.8,true);
  assert.equal(c.sample('b','run-b','programme01',625.8,true).roomAligned,true);
  t+=6000;assert.equal(c.sample('b','run-b','programme01',631.8,true).roomAligned,false);
  c.leave('b','wrong');assert.equal(c.programmes.get('programme01').peers.size,2);
  const different=c.sample('b','run-b','programme02',1000);assert.equal(different.watchers,1);
  c.leave('a');assert.equal(c.programmes.has('programme01'),false);
  t+=17000;c.sweep();assert.equal(c.viewers.size,0);assert.equal(c.programmes.size,0);
});
const js=await readFile(new URL('../programme-clock.js',import.meta.url),'utf8');
function fixture({embedded=true,canSeek=true,landingLoss=[],rates=null,canHold=false,initial=118,duration=3600}={}){
  let t=10000,seconds=initial,state=1,interval,rate=1,timerId=0;
  const statuses=[],requests=[],seeks=[],changes=[],timers=new Map();
  const win={addEventListener(){}},location={origin:'https://cinema.example'};
  const clocks=new ProgrammeClocks(()=>t);
  const player={getVideoUrl:()=> 'https://www.youtube.com/watch?v=abcdefghijk',getPlayerState:()=>state,
    getDuration:()=>duration,getCurrentTime:()=>seconds,seekTo:n=>{seeks.push(n);if(canSeek)seconds=n-(landingLoss[seeks.length-1]??0);}};
  if(rates){player.getAvailablePlaybackRates=()=>rates;player.getPlaybackRate=()=>rate;
    player.setPlaybackRate=r=>{changes.push(r);rate=r;};}
  if(canHold){player.pauseVideo=()=>{changes.push('pause');state=2;};
    player.playVideo=()=>{changes.push('resume');state=1;};}
  const scope={window:win,parent:embedded?{location}:win,location,crypto:{randomUUID:()=> 'test-watch-id'},URL,AbortSignal,
    performance:{now:()=>t},setInterval:fn=>(interval=fn,1),clearInterval:()=>{interval=null;},
    setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{at:t+ms,fn});return id;},clearTimeout:id=>timers.delete(id),
    document:{hidden:false,addEventListener(){},removeEventListener(){}},fetch:async(_,o)=>{
      const req=JSON.parse(o.body);requests.push(req);
      const answer=req.leave?{}:clocks.sample(req.peerId,req.run,req.videoId,req.seconds,req.verified);
      return {ok:true,json:async()=>answer};
    }};
  vm.runInNewContext(js,scope);
  const control=win.createProgrammeClock({getPlayer:()=>player,getVideoId:()=> 'abcdefghijk',onStatus:s=>statuses.push(s)});
  return {control,statuses,seeks,requests,changes,setState:v=>{state=v;},async cycle(count=1){
    for(let i=0;i<count;i++){
      const until=t+1200;
      for(const [key,timer] of [...timers].sort((a,b)=>a[1].at-b[1].at)){
        if(timer.at>until||!timers.delete(key))continue;
        if(state===1)seconds+=(timer.at-t)*rate/1000;t=timer.at;timer.fn();
      }
      if(state===1)seconds+=(until-t)*rate/1000;t=until;await interval?.();
    }
  }};
}
test('same-origin subscribed playback converges, pauses are respected, standalone never reports',async()=>{
  const f=fixture();f.control.setPeer('a');await f.cycle(12);
  assert.equal(f.seeks.length,1);assert.equal(f.statuses.at(-1).aligned,true);
  f.setState(3);const before=f.requests.length;await f.cycle(3);assert.equal(f.requests.length,before);
  f.control.setPeer(null);assert.equal(f.requests.at(-1).leave,true);
  const standalone=fixture({embedded:false});standalone.control.setPeer('a');await standalone.cycle(4);
  assert.equal(standalone.requests.length,0);
});
test('ignored DVR seek is bounded and the native stream keeps playing',async()=>{
  const f=fixture({canSeek:false});f.control.setPeer('a');await f.cycle(38);
  assert.equal(f.seeks.length,3);assert.equal(f.statuses.at(-1).phase,'native');
  assert.equal(f.statuses.at(-1).aligned,false);
});
test('live duration 85 seconds behind the advancing playhead neither rejects nor clamps a valid seek',async()=>{
  const f=fixture({initial:44095.27,duration:44010});f.control.setPeer('a');await f.cycle(14);
  assert.equal(f.seeks.length,1);assert.ok(f.seeks[0]>44085);
  const state=f.statuses.at(-1);
  assert.equal(state.phase,'following');assert.equal(state.aligned,true);
  assert.equal(state.durationSeconds,44010);assert.ok(state.apiSeconds>state.durationSeconds+85);
  assert.ok(Math.abs(state.driftMs)<=350);
});
test('a five-second first landing error can converge on the second unmodified seek',async()=>{
  const f=fixture({landingLoss:[5.8,0],rates:[.5,1,1.5]});f.control.setPeer('a');await f.cycle(24);
  assert.equal(f.seeks.length,2);assert.deepEqual(f.changes,[]);assert.equal(f.statuses.at(-1).aligned,true);
});
test('persistent repeated landing error can recover with supported rate and restore normal playback',async()=>{
  const f=fixture({landingLoss:[4.9,4.9],rates:[.5,1,1.5]});f.control.setPeer('a');await f.cycle(35);
  assert.equal(f.seeks.length,2);assert.ok(f.changes.includes(1.5));assert.equal(f.changes.at(-1),1);
  assert.equal(f.statuses.at(-1).aligned,true);
});
test('repeated earlier GOP landings yield bounded feed-forward when normal speed is the only option',async()=>{
  const f=fixture({landingLoss:[3.9,3.9,3.9],rates:[1]});f.control.setPeer('a');await f.cycle(36);
  assert.equal(f.seeks.length,3);assert.equal(f.statuses.at(-1).aligned,true);assert.deepEqual(f.changes,[]);
});
test('persistent forward landing can wait on a decoded frame without a third backward seek',async()=>{
  const f=fixture({landingLoss:[-2,-2],rates:[1],canHold:true});f.control.setPeer('a');await f.cycle(36);
  assert.equal(f.seeks.length,2);assert.deepEqual(f.changes,['pause','resume']);assert.equal(f.statuses.at(-1).aligned,true);
});
test('two individual tolerance passes cannot label a room aligned when the pair is 600ms apart',()=>{
  let at=1000;const c=new ProgrammeClocks(()=>at);c.sample('a','watch-a','programme01',606);
  at+=1000;c.sample('a','watch-a','programme01',601.30,true);
  const r=c.sample('b','watch-b','programme01',600.70,true);
  assert.equal(r.pairDeltaMs,600);assert.equal(r.roomAligned,false);
});
