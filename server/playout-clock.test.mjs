import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PlayoutClock} from './playout-clock.mjs';

const target=(anchor,at)=>Math.min(anchor.capMs,anchor.mediaMs+Math.max(0,at-anchor.serverMs)*anchor.rate);
test('publisher stalls, resumes with hysteresis and two clients extrapolate the same room time',()=>{
  const c=new PlayoutClock();
  c.ingest(4000,0,4000);
  assert.equal(c.snapshot(4200).phase,'buffering');
  c.ingest(4800,0,5000);
  const a=c.snapshot(5300), b=c.snapshot(5650);
  assert.equal(a.phase,'playing');assert.equal(target(a,5800),target(b,5800));
  const stopped=c.snapshot(14000);
  assert.deepEqual([stopped.phase,stopped.mediaMs,stopped.rate],['stalled',3600,0]);
  c.ingest(5200,0,15000);assert.equal(c.snapshot(15800).mediaMs,3600);
  c.ingest(7400,0,16000);
  const resumed=c.snapshot(16000);
  assert.deepEqual([resumed.phase,resumed.mediaMs,resumed.rate],['playing',3600,1]);
  assert.ok(resumed.revision>stopped.revision);
  assert.equal(c.snapshot(16250).mediaMs,3850);
  c.ingest(7200,0,16500);
  assert.equal(c.snapshot(16500).mediaMs,4100);
  c.ingest(71000,51000,17000);
  assert.equal(c.snapshot(17000).mediaMs,51000);
});
test('arbitrary burst arrivals never make the clock rewind or advance past available media',()=>{
  const c=new PlayoutClock();let live=0,previous=0;
  for(let i=0;i<240;i++){
    const now=i*400;
    if(i%53<29){live+=i%3===0?850:175;c.ingest(live,Math.max(0,live-45000),now);}
    const snap=c.snapshot(now+371);
    assert.ok(snap.mediaMs>=previous && snap.mediaMs<=snap.capMs && snap.capMs<=live);
    previous=snap.mediaMs;
  }
});
