import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../huya-programme.js',import.meta.url),'utf8');
class Element extends EventTarget {
  constructor(tag) {
    super();this.tag=tag;this.style={};this.dataset={};this.contentWindow={};
    this.duration=7200;this.currentTime=0;this.paused=true;this.seeking=false;this.playCalls=0;
  }
  remove(){this.removed=true;}
  load(){}
  pause(){this.paused=true;}
  play(){this.playCalls++;this.paused=false;return Promise.resolve();}
  removeAttribute(){}
  canPlayType(){return '';}
  emit(name){this.dispatchEvent(new Event(name));}
}
async function fixture(override={}, loadLibrary) {
  let snapshot={state:'replay',id:'A',position:1000,asOf:Date.now(),sources:[
    {url:'https://cdn.example/720.mp4',height:720,bitrate:2200},
    {url:'https://cdn.example/1080.mp4',height:1080,bitrate:4000}
  ],...override};
  const window=new EventTarget(),elements=[],announced=[],requests=[];
  const danmuStates=[];
  window.createHuyaDanmu=()=>({setEnabled:value=>danmuStates.push(value),close(){}});
  let now=Date.now();
  let poll,volume=0.6,delayNext;
  const document={createElement:tag=>{const e=new Element(tag);elements.push(e);return e;},
    head:{append(node){loadLibrary?.(window,node);}}};
  runInNewContext(script,{window,document,URLSearchParams,AbortController,
    Date:{now:()=>now},
    fetch:async(url,options)=>{
      requests.push({url,signal:options.signal});
      const response=snapshot, wait=delayNext;delayNext=null;
      if(wait) await wait;
      return {ok:true,json:async()=>response};
    },setTimeout,clearTimeout,
    setInterval:f=>(poll=f,1),clearInterval:()=>{}});
  const status={};
  const api=window.createHuyaProgramme({stage:Object.assign(new EventTarget(),{append(){},insertBefore(){}}),status,
    volume:()=>volume,confirmSound(){},announce:(...msg)=>announced.push(msg)});
  await new Promise(setImmediate);
  return {window,api,status,announced,requests,danmuStates,elements,advance:ms=>{now+=ms;},setSnapshot:v=>{snapshot=v;},
    holdNext(){let finish;delayNext=new Promise(resolve=>{finish=resolve;});return finish;},
    find:tag=>tag==='button' ? elements.find(e=>e.tag===tag&&!e.removed) : elements.findLast(e=>e.tag===tag&&!e.removed),
    setVolume(v){volume=v;api.applyVolume();},async update(v){snapshot=v;await poll();}};
}
test('live high quality starts with danmu enabled and exposes only its toggle',async()=>{
  const f=await fixture({state:'live',id:'live',sources:[{url:'https://cdn.example/live.mp4',height:1080}]});
  try {
    assert.deepEqual(f.danmuStates,[true]);
    const buttons=f.elements.filter(e=>e.tag==='button'&&!e.removed);
    assert.equal(buttons[0].hidden,true);
    assert.equal(buttons[1].hidden,false);
    assert.equal(buttons[1].textContent,'关闭弹幕');
    buttons[1].emit('click');
    assert.equal(f.danmuStates.at(-1),false);
    assert.equal(buttons[1].textContent,'开启弹幕');
  } finally {f.api.close();}
});
test('starts highest replay at room position and reports decoded height after playing',async()=>{
  const f=await fixture();
  try {
    const v=f.find('video');assert.ok(v.src.endsWith('1080.mp4'));
    v.emit('loadedmetadata');assert.ok(v.currentTime>=1000&&v.currentTime<1002);assert.equal(v.playCalls,0);
    v.emit('seeked');assert.equal(v.playCalls,1);assert.equal(v.dataset.playing,undefined);
    v.videoHeight=1080;v.emit('playing');assert.equal(v.dataset.playing,'1');
    assert.match(f.announced.at(-1)[1],/1080p/);f.setVolume(0);assert.equal(v.muted,true);
    const switchPlayer=f.find('button');
    assert.equal(switchPlayer.hidden,true);
    switchPlayer.emit('click');
    assert.match(f.find('iframe').src,/simple=1&danmu=1/);assert.ok(v.removed);
    assert.equal(switchPlayer.hidden,true);
    switchPlayer.emit('click');
    await new Promise(setImmediate);
    const retry=f.find('video');assert.ok(retry.src.endsWith('1080.mp4'));
    retry.emit('error');assert.ok(f.find('video').src.endsWith('720.mp4'));
    f.find('video').emit('error');const native=f.find('iframe');
    assert.match(native.src,/simple=1&danmu=1/);assert.ok(retry.removed);
  } finally {f.api.close();}
});
test('rejects missing replay position, reacquires on later metadata, and unloads on a stop',async()=>{
  const f=await fixture({position:null});
  try {
    const native=f.find('iframe');assert.ok(native);assert.equal(f.find('video'),undefined);
    const send=(origin,source)=>{const e=new Event('message');Object.assign(e,{origin,source,data:'{"code":"stateChange","data":1}'});f.window.dispatchEvent(e);};
    send('https://untrusted.example',native.contentWindow);assert.equal(native.dataset.playing,undefined);
    send('https://liveshare.huya.com',{});assert.equal(native.dataset.playing,undefined);
    send('https://liveshare.huya.com',native.contentWindow);assert.equal(native.dataset.playing,'1');
    await f.update({state:'replay',id:'A',position:111,asOf:Date.now(),sources:[{url:'https://cdn.example/a.mp4',height:720}]});
    assert.ok(f.find('video'));await f.update({state:'offline',id:'',sources:[]});
    assert.equal(f.find('video'),undefined);assert.match(f.status.textContent,/未开播/);
  } finally {f.api.close();}
});
test('keeps live original quality first when platform reports no dimensions',async()=>{
  const f=await fixture({state:'live',position:null,sources:[
    {url:'https://cdn.example/original.mp4',height:0,bitrate:0},
    {url:'https://cdn.example/720.mp4',height:720,bitrate:2200}
  ]});
  try {assert.ok(f.find('video').src.endsWith('original.mp4'));} finally {f.api.close();}
});
test('loads an FLV decoder only for an FLV source and never repeats a failed URL',async()=>{
  const source='https://cdn.example/opaque?signature=original%2b%2F&ratio=2000';
  const second='https://cdn.example/alternate.flv?signature=other%2B';
  const candidates=[], scripts=[];
  const f=await fixture({state:'live',position:null,sources:[
    {url:source,format:'flv'},{url:source,format:'flv'},{url:second},{url:'https://cdn.example/fallback.mp4'},
  ]},(window,script)=>{
    scripts.push(script.src);
    window.flvjs={isSupported:()=>true,getFeatureList:()=>({mseLiveFlvPlayback:true}),Events:{ERROR:'error'},
      createPlayer(options){
        const player={options,on(_,listener){player.error=listener;},attachMediaElement(video){player.video=video;},
          load(){player.loaded=true;},destroy(){player.destroyed=true;}};
        candidates.push(player);
        return player;
      }};
    script.onload();
  });
  try {
    assert.deepEqual(scripts,['/vendor/flv-1.6.2.min.js']);
    assert.equal(candidates[0].options.url,source);
    assert.equal(candidates[0].options.withCredentials,false);
    assert.equal(candidates[0].options.isLive,true);
    assert.equal(candidates[0].loaded,true);
    candidates[0].video.videoHeight=720;
    candidates[0].video.emit('playing');
    assert.match(f.announced.at(-1)[1],/720p/);
    candidates[0].error('NetworkError','HttpStatusCodeInvalid',{code:502});
    await new Promise(setImmediate);
    assert.equal(candidates[0].destroyed,true);
    assert.equal(candidates[1].options.url,second);
    candidates[1].video.emit('ended');
    assert.equal(candidates[1].destroyed,true);
    assert.match(f.find('video').src,/fallback\.mp4$/);
    f.find('button').emit('click');
    assert.match(f.find('iframe').src,/danmu=1/);
    f.find('button').emit('click');
    await new Promise(setImmediate);
    assert.match(f.find('video').src,/fallback\.mp4$/);
    assert.equal(candidates.length,2);
    assert.equal(scripts.length,1);
  } finally {f.api.close();}
});
test('fetches on entry and on expiry after a disconnect, keeps the healthy decoder during polls',async()=>{
  const start=Date.now();
  const info=(name,expiresAt)=>({state:'live',id:'10188',sources:[{url:'https://cdn.example/'+name+'.mp4',expiresAt}]});
  const f=await fixture(info('first',start+60000));
  try {
    assert.equal(f.requests[0].url,'/api/huya?fresh=1');
    const video=f.find('video');
    f.advance(65000);
    await f.update(info('standby',start+120000));
    assert.equal(f.requests[1].url,'/api/huya');
    assert.equal(f.find('video'),video);
    f.setSnapshot(info('fresh',start+180000));
    video.emit('ended');
    await new Promise(setImmediate);
    assert.equal(f.requests[2].url,'/api/huya?fresh=1');
    assert.match(f.find('video').src,/fresh\.mp4$/);
    f.find('video').emit('ended');
    assert.equal(f.find('iframe'),undefined);
    assert.match(f.status.textContent,/直连暂时不可用/);
    await f.update(info('other',start+240000));
    assert.equal(f.find('video'),undefined);
    assert.equal(f.requests.length,4);
  } finally {f.api.close();}
});
test('filters stale sources on entry and blocks retries after explicit CDN denial',async()=>{
  const snapshot={state:'live',id:'10188',sources:[
    {url:'https://cdn.example/old.mp4',expiresAt:Date.now()-1000},
    {url:'https://cdn.example/valid.flv',format:'flv'}
  ]};
  let error;
  const f=await fixture(snapshot,(window,script)=>{
    window.flvjs={Events:{ERROR:'error'},isSupported:()=>true,
      createPlayer:()=>({on:(_,listener)=>{error=listener;},destroy(){},attachMediaElement(){},load(){}})};
    script.onload();
  });
  try {
    error('NetworkError','HttpStatusCodeInvalid',{code:403});
    assert.equal(f.find('iframe'),undefined);
    assert.match(f.status.textContent,/限制/);
    assert.equal(f.find('button').hidden,true);
    await f.update({...snapshot,sources:[{url:'https://cdn.example/other.mp4'}]});
    assert.equal(f.find('video'),undefined);
    assert.equal(f.requests.length,2);
    f.find('button').emit('click');
    assert.ok(f.find('iframe'));
  } finally {f.api.close();}
});
test('a late response cannot replace a newer selection or start a player after leaving',async()=>{
  const live=name=>({state:'live',id:name,sources:[{url:'https://cdn.example/'+name+'.mp4'}]});
  const f=await fixture(live('first'));
  try {
    const release=f.holdNext();
    const poll=f.update(live('stale'));
    const stale=f.requests.at(-1);
    f.find('button').emit('click');
    f.setSnapshot(live('new'));
    f.find('button').emit('click');
    await new Promise(setImmediate);
    assert.equal(stale.signal.aborted,true);
    release();
    await poll;
    assert.match(f.find('video').src,/new\.mp4$/);
    const finish=f.holdNext();
    const pending=f.update(live('late'));
    f.api.close();
    assert.equal(f.requests.at(-1).signal.aborted,true);
    finish();
    await pending;
    assert.equal(f.find('video'),undefined);
    assert.equal(f.find('iframe'),undefined);
  } finally {f.api.close();}
});
