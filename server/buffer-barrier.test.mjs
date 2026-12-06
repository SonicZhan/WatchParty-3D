import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PlayoutClock} from './playout-clock.mjs';
import {BufferBarrier} from './buffer-barrier.mjs';
const good={bufferedStart:0,bufferedEnd:9000,ready:true,hidden:false};
const low={bufferedStart:null,bufferedEnd:null,ready:false,hidden:false};
function room(){
  const c=new PlayoutClock(),b=new BufferBarrier(c);
  c.ingest(8000,0,1000);b.report('a',good,1000);b.tick(['a'],1000,8000);
  return {c,b};
}
test('late arrival freezes the room; a gap or future-only interval cannot release it',()=>{
  const {c,b}=room();const pair=['a','b'];
  const wait=b.tick(pair,1300,8000);assert.equal(wait.phase,'waiting');
  assert.deepEqual(wait.waitingFor,['b']);
  const target=wait.targetMs;
  b.report('b',{...good,bufferedStart:target+500},1500);
  assert.equal(b.tick(pair,1500,8000).phase,'waiting');
  assert.equal(c.snapshot(3500).mediaMs,target);
  b.report('b',{...good,bufferedStart:target-50,bufferedEnd:target+1990},3600);
  assert.equal(b.tick(pair,3600,8000).phase,'idle');
  assert.equal(c.snapshot(3700).mediaMs,target+100);
});
test('low buffer during playback, leave, rejoin, hide and stale feedback',()=>{
  const {c,b}=room();const pair=['a','b'];
  b.report('b',good,1050);assert.equal(b.tick(pair,1050,8000).phase,'idle');
  b.report('b',low,2100);assert.equal(b.tick(pair,2100,8000).phase,'waiting');
  assert.equal(b.tick(['a'],2200,8000).phase,'idle');assert.equal(c.phase,'playing');
  c.ingest(16000,0,5200);b.report('a',{...good,bufferedEnd:16000},5200);
  assert.equal(b.tick(['a','rejoined'],5300,16000).phase,'waiting');
  b.report('rejoined',{...low,hidden:true},5400);
  assert.ok(b.tick(['a','rejoined'],5400,16000).bypassed.includes('rejoined'));
  assert.equal(c.phase,'playing');
  b.report('a',{...good,bufferedEnd:16000},14200);assert.equal(b.tick(['a','rejoined'],14200,16000).phase,'idle');
});
test('continuous bad feedback cannot hold the room forever',()=>{
  const {c,b}=room();const pair=['a','b'];
  b.tick(pair,1000,8000);
  for(let now=2000;now<=20500;now+=500){
    c.ingest(8000+now,0,now);
    b.report('a',{...good,bufferedEnd:8000+now},now);b.report('b',low,now);
    b.tick(pair,now,8000+now);
  }
  assert.equal(c.phase,'playing');
  const d=b.tick(pair,20700,28000);assert.equal(d.phase,'idle');assert.ok(d.bypassed.includes('b'));
});
