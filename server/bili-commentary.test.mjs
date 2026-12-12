import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL('../bili-commentary.js', import.meta.url), 'utf8');
const ranges = {length:1, start:() => 0, end:() => 500};
function media(time) {
  return Object.assign(new EventTarget(), {
    currentTime:time, playbackRate:1, videoWidth:1280, paused:false, seeking:false,
    buffered:ranges, seekable:ranges, readyState:4, play(){ this.paused = false; return Promise.resolve(); },
    pause(){ this.paused = true; }, load(){}, removeAttribute(){}
  });
}

function fixture({ limit = 0 } = {}) {
  const video = media(50), audio = media(5);
  let tick, clock = 0, instance, reply, requests = 0, sameTimeline = true;
  const requestBodies = [];
  const blends = [], states = [];
  class Hls {
    static Events = {LEVEL_UPDATED:'level', FRAG_BUFFERED:'buffered', MANIFEST_PARSED:'manifest', ERROR:'error'};
    static isSupported() {return true;}
    constructor(){ this.events = {}; instance = this; }
    on(name, handler){ this.events[name] = handler; }
    emit(name, data){ this.events[name]?.(name, data); }
    loadSource(){ this.emit('manifest'); }
    attachMedia(){}
    destroy(){ this.destroyed = true; }
  }
  const context = {
    document:{createElement:tag => tag === 'audio' ? audio :
      {getContext:() => ({drawImage(){},getImageData:() => ({data:new Uint8Array(576)})})}},
    window:{}, setInterval:cb => { tick=cb; return 1; }, clearInterval:() => {tick=null;},
    setTimeout, clearTimeout, AbortController, btoa, performance:{now:() => clock},
    fetch:async (_, init) => {
      requests++;
      const body = JSON.parse(init.body);
      requestBodies.push(body);
      assert.equal(body.frames[0].gray.length,192);
      if (requests <= limit) return {ok:false,status:429};
      return {ok:true,json:() => new Promise(resolve => {
        reply = result => resolve({epoch:body.epoch, generation:body.generation, ...result});
      })};
    }
  };
  runInNewContext(script, context);
  const api = context.window.createBiliCommentary({video,hlsClass:Hls,
    getVolume:() => 0.6, onBlend:v => blends.push(v), onState:v => states.push(v),
    sameVideoTimeline:() => sameTimeline});
  function status(generation='active') {
    api.update({state:'live',generation,audioUrl:'/api/commentary/live.m3u8',liveEdgeSeconds:140,
      segmentSeconds:[{seq:99,start:100},{seq:100,start:120}]});
    instance.emit('level',{details:{fragments:[{sn:99,start:5},{sn:100,start:25}]}});
  }
  function advance(n, {advanceAudio = true} = {}) {
    for (let i=0; i<n; i++) {
      clock+=500;
      video.currentTime+=0.5;
      if (advanceAudio) audio.currentTime+=0.5;
      tick?.();
    }
  }
  return {api,status,advance,audio,video,blends,states,requestBodies,requests:() => requests,
    setSameTimeline(value) {sameTimeline = value;},
    reply:async (result = {ok:true, offsetSeconds:50}) => {
      await new Promise(setImmediate);
      reply(result.ok ? {score:0.9, margin:0.3, ...result} : result);
      await new Promise(setImmediate);
    },
    running:() => Boolean(tick), instance:() => instance};
}

test('waits for match, maps fragment local time, silences commentary on seek and stop', async () => {
  const f = fixture();
  f.status(); f.api.activate(); f.advance(16);
  assert.deepEqual(f.blends,[]);
  assert.equal(f.requests(),1);
  await f.reply();
  f.advance(1);
  assert.equal(f.blends.at(-1),true);
  assert.equal(f.audio.volume,0.6);
  assert.equal(f.audio.muted,false);
  f.video.dispatchEvent(new Event('seeking'));
  assert.equal(f.audio.muted,true);
  assert.equal(f.blends.at(-1),false);
  f.api.update(null);
  assert.equal(f.states.at(-1),'source');
  assert.equal(f.running(),false);
  f.api.close();
});

test('ambiguous frames neither cancel nor extend a recently verified alignment', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status(); f.api.activate(); f.advance(16);
  await f.reply();
  f.advance(6);
  await f.reply({ok:false, reason:'ambiguous-match'});
  f.advance(1);
  assert.equal(f.audio.muted,false);
  for (let i=0; i<3; i++) { f.status(); f.advance(16); }
  assert.equal(f.audio.muted,true);
});

test('discards a delayed response after a change of generation and stops on stale status', async () => {
  const f = fixture();
  f.status('old'); f.api.activate(); f.advance(16);
  // Receive the headers before changing generation, with the JSON body still in flight.
  await new Promise(setImmediate);
  const old = f.instance();
  f.status('new');
  assert.equal(old.destroyed,true);
  await f.reply();
  f.advance(2);
  assert.deepEqual(f.blends,[]);
  f.advance(40);
  assert.equal(f.states.at(-1),'source');
  assert.equal(f.running(),false);
  f.api.close();
});

test('first match covers at least six seconds and starts around seven seconds', t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status();
  f.api.activate();
  f.advance(12);
  assert.equal(f.requests(), 0, 'six seconds of elapsed time cannot yet provide a six-second sample span');
  f.advance(3);
  assert.equal(f.requests(), 1, 'first match should start by seven and a half seconds');
  const frames = f.requestBodies[0].frames;
  assert.ok(frames.at(-1).time - frames[0].time >= 6, 'request spans at least six seconds');
});

test('a frozen or paused picture cannot renew the same matching window', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status(); f.api.activate(); f.advance(16);
  await f.reply();
  const requests = f.requests();
  f.video.paused = true;
  f.advance(20);
  assert.equal(f.requests(), requests);
  assert.equal(f.audio.muted, true);
});

test('an activated commentary track can resume after a media pause', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status(); f.api.activate(); f.advance(16);
  await f.reply();
  f.advance(1);
  f.audio.pause();
  f.audio.dispatchEvent(new Event('pause'));
  assert.equal(f.audio.muted, true);
  f.advance(1);
  assert.equal(f.audio.paused, false);
});

test('loss of a verified match retries on the acquisition interval', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status(); f.api.activate(); f.advance(16);
  await f.reply();
  f.advance(6);
  await f.reply({ok:false,reason:'no-reliable-match'});
  const requests = f.requests();
  f.advance(3);
  assert.ok(f.requests() > requests);
  assert.equal(f.audio.muted,true);
});

test('an old matched picture cannot unmute a different current shot', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status(); f.api.activate(); f.advance(16);
  f.video.currentTime += 14;
  f.audio.currentTime += 14;
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted,true);
});

test('controlled buffered rewind preserves a verified mapping, while a normal seek invalidates it', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status();
  f.api.activate();
  f.advance(20);
  await f.reply({ok:true, offsetSeconds:80});
  f.advance(1);
  assert.ok(f.video.currentTime < 60, 'matching beyond live edge seeks video back inside its buffer');
  f.video.dispatchEvent(new Event('seeking'));
  assert.equal(f.audio.muted, true, 'audio remains muted while the internal seek is in flight');
  f.audio.currentTime = f.video.currentTime + 80 - 95;
  f.video.dispatchEvent(new Event('seeked'));
  f.advance(1);
  assert.equal(f.audio.muted, false, 'internal buffered rewind keeps the verified mapping');
  f.video.currentTime += 5;
  f.video.dispatchEvent(new Event('seeking'));
  assert.equal(f.audio.muted, true, 'an ordinary seek clears the verified mapping');
  f.advance(1);
  assert.equal(f.audio.muted, true, 'ordinary seek must wait for a fresh match');
});

test('a user seek interrupting the internal rewind discards the pending mapping', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status();
  f.api.activate();
  f.advance(20);
  await f.reply({ok:true, offsetSeconds:80});
  f.advance(1);
  f.video.dispatchEvent(new Event('seeking'));
  f.video.currentTime += 5;
  f.video.dispatchEvent(new Event('seeking'));
  f.video.dispatchEvent(new Event('seeked'));
  f.audio.currentTime = f.video.currentTime + 80 - 95;
  f.advance(1);
  assert.equal(f.audio.muted, true, 'user intervention requires a fresh verified match');
});

test('a generation change cancels a pending internal rewind', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status('old');
  f.api.activate();
  f.advance(20);
  await f.reply({ok:true, offsetSeconds:80});
  f.advance(1);
  f.video.dispatchEvent(new Event('seeking'));
  f.status('new');
  f.video.dispatchEvent(new Event('seeked'));
  f.advance(1);
  assert.equal(f.audio.muted, true, 'old mapping cannot survive the new generation');
});

test('an unproven timeline cannot reuse a mapping after a buffered rewind', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.setSameTimeline(false);
  f.status();
  f.api.activate();
  f.advance(20);
  await f.reply({ok:true, offsetSeconds:80});
  const before = f.video.currentTime;
  f.advance(1);
  if (f.video.currentTime < before) {
    f.video.dispatchEvent(new Event('seeking'));
    f.video.dispatchEvent(new Event('seeked'));
  }
  f.audio.currentTime = f.video.currentTime + 80 - 95;
  f.advance(1);
  assert.equal(f.audio.muted, true, 'unproven continuity requires a fresh verified match');
});

test('generation changes clear a previously verified mapping', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status('old');
  f.api.activate();
  f.advance(20);
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted, false);
  f.status('new');
  assert.equal(f.audio.muted, true);
  f.advance(1);
  assert.equal(f.audio.muted, true, 'new generation must wait for its own match');
});

test('stalled audio at an unbuffered position can seek to the buffered matched target', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status();
  f.api.activate();
  f.advance(20);
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted, false);
  f.audio.buffered = {length:1, start:() => 0, end:() => 60};
  f.audio.seekable = f.audio.buffered;
  f.audio.currentTime = 100;
  f.audio.seeking = true;
  f.advance(4, {advanceAudio:false});
  assert.equal(f.audio.currentTime, 100);
  f.audio.seeking = false;
  f.advance(1, {advanceAudio:false});
  assert.ok(f.audio.currentTime >= 0 && f.audio.currentTime < 60,
    'stalled audio must seek to the buffered matched target');
});


test('starting state collects video frames without sound and matches promptly when live arrives', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.api.activate();
  f.api.update({state:'starting', online:true, generation:'active'});
  f.advance(16);
  assert.equal(f.requests(), 0, 'starting must not request a match before audio is available');
  assert.equal(f.audio.muted, true, 'starting must not play commentary');
  assert.notEqual(f.blends.at(-1), true);
  f.status('active');
  f.advance(1);
  assert.equal(f.requests(), 1, 'already collected picture should be usable on the first live tick');
  const frames = f.requestBodies[0].frames;
  assert.ok(frames.at(-1).time - frames[0].time >= 6);
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted, false, 'only a verified live match enables commentary');
});

test('starting a new generation immediately silences old commentary and resamples video', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.status('old');
  f.api.activate();
  f.advance(16);
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted, false);
  const generationStart = f.video.currentTime;
  f.api.update({state:'starting', online:true, generation:'new'});
  assert.equal(f.audio.muted, true, 'generation change must immediately stop old audio');
  f.advance(12);
  assert.equal(f.requests(), 1, 'starting may sample but cannot match');
  f.status('new');
  f.advance(1);
  assert.equal(f.requests(), 2, 'new generation uses the fresh starting samples');
  const frames = f.requestBodies.at(-1).frames;
  assert.ok(frames[0].time > generationStart, 'old generation samples must not survive');
  assert.equal(f.audio.muted, true, 'new generation stays silent until its own match');
});

test('low confidence and ambiguous short-window matches cannot enable commentary', async t => {
  for (const result of [
    {ok:true, offsetSeconds:50, score:0.79, margin:0.3},
    {ok:true, offsetSeconds:50, score:0.9, margin:0.11},
    {ok:false, reason:'ambiguous-match'},
  ]) {
    const f = fixture();
    try {
      f.status();
      f.api.activate();
      f.advance(15);
      assert.equal(f.requests(), 1);
      assert.ok(f.requestBodies[0].frames.length < 20, 'test uses the short window');
      await f.reply(result);
      f.advance(1);
      assert.equal(f.audio.muted, true, 'unreliable match must not enable commentary');
      assert.notEqual(f.blends.at(-1), true);
    } finally {
      f.api.close();
    }
  }
});

test('unproven timeline never substitutes historical pictures for a current match', async t => {
  const f = fixture();
  t.after(() => f.api.close());
  f.setSameTimeline(false);
  f.api.activate();
  for (let cycle = 0; cycle < 10; cycle++) {
    f.status();
    const before = f.requests();
    f.advance(5);
    if (f.requests() === before) continue;
    const sampled = f.requestBodies.at(-1).frames.at(-1).time;
    assert.ok(f.video.currentTime - sampled <= 2.5, 'old sample on an unproven timeline');
    await f.reply({ok:false, reason:'no-reliable-match'});
  }
  assert.ok(f.requests() > 3);
});

test('a crowded worker backs off repeated throttled matches and eventually resumes', async t => {
  const f = fixture({ limit: 2 });
  t.after(() => f.api.close());
  f.status();
  f.api.activate();
  f.advance(13);
  await new Promise(setImmediate);
  assert.equal(f.requests(), 1);
  for (let i = 0; i < 9 && f.requests() === 1; i++) f.advance(1);
  await new Promise(setImmediate);
  assert.equal(f.requests(), 2);
  f.advance(7);
  assert.equal(f.requests(), 2, 'second throttle must delay the next attempt by at least four seconds');
  f.status();
  f.advance(10);
  assert.equal(f.requests(), 3);
  await f.reply();
  f.advance(1);
  assert.equal(f.audio.muted, false);
});
