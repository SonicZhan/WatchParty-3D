import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {WebmWindow} from './webm-window.mjs';

const ffmpeg=(args,input)=>spawnSync('ffmpeg',['-hide_banner','-loglevel','error',...args],{input,maxBuffer:12*1024*1024});
test('real VP8/Opus remux, partial EBML headers, random access and eviction',t=>{
  if(ffmpeg(['-version']).error?.code==='ENOENT'){t.skip('FFmpeg unavailable');return;}
  const encode=ffmpeg(['-f','lavfi','-i','testsrc2=size=96x64:rate=12','-f','lavfi','-i','sine=frequency=440',
    '-t','52','-c:v','libvpx','-deadline','realtime','-cpu-used','8','-b:v','55k','-g','12',
    '-c:a','libopus','-b:a','16k','-cluster_time_limit','1000','-live','1','-f','webm','pipe:1']);
  assert.equal(encode.status,0,encode.stderr.toString());
  const w=new WebmWindow(),sizes=[1,2,9,3,1793,8192,37,615];
  for(let at=0,i=0;at<encode.stdout.length;i++){
    const end=Math.min(encode.stdout.length,at+sizes[i%sizes.length]);w.append(encode.stdout.subarray(at,end));at=end;
  }
  w.flush();
  assert.ok(w.chunks[0].seq>0);
  assert.ok(w.chunks[0].key);
  assert.ok(w.liveMs>51000);
  const from=w.chunks.findIndex(c=>c.key&&c.timeMs>=43000);
  assert.ok(from>0);
  const fetched=Buffer.concat([w.init,...w.chunks.slice(from).map(c=>c.data)]);
  const decoded=ffmpeg(['-xerror','-i','pipe:0','-map','0:v:0','-map','0:a:0','-f','null','-'],fetched);
  assert.equal(decoded.status,0,decoded.stderr.toString());
});
test('reject malformed and oversized EBML declarations',()=>{
  for(const b of [Buffer.alloc(9),Buffer.from('1a45dfa310200000','hex')]){
    assert.throws(()=>new WebmWindow().append(b),/invalid_webm/);
  }
});

test('VP8 without audio is accepted only for a matching video-only relay', t => {
  const encoded = ffmpeg(['-f','lavfi','-i','testsrc2=size=128x96:rate=12','-t','2','-c:v','libvpx',
    '-deadline','realtime','-g','12','-an','-live','1','-f','webm','pipe:1']);
  if(encoded.error?.code==='ENOENT'){t.skip('FFmpeg unavailable');return;}
  assert.equal(encoded.status,0,encoded.stderr.toString());
  assert.throws(()=>new WebmWindow().append(encoded.stdout),/invalid_webm/);
  const w = new WebmWindow({ audio: false });
  w.append(encoded.stdout);
  w.flush();
  assert.ok(w.init && w.chunks[0].key && w.liveMs > 1500);
  assert.equal(ffmpeg(['-xerror','-i','pipe:0','-map','0:v:0','-f','null','-'],
    Buffer.concat([w.init,...w.chunks.map(c => c.data)])).status,0);
});
