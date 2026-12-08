import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {createHuyaProgrammeResolver as createResolver, createHuyaRoomResolver} from './huya-live.mjs';
const createHuyaProgrammeResolver = (fetchPage, now) => createResolver(
  (url, options) => url === 'https://www.huya.com/10188' ? Promise.resolve(new Response('')) : fetchPage(url, options), now);

const now = 1796449003000;
const profileUrl = 'https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=10188';
const momentUrl = 'https://liveapi.huya.com/moment/getMomentContent?videoId=123456';
const recording = 'http://videoal-platform.cdn.huya.com/vhuya/danmu/liverecord/456';
const replay = {data:{realLiveStatus:'REPLAY',liveStatus:'OFF',liveData:{
  uid:456, hls:`${recording}/preview.m3u8?vid=123456`, videoSyncTime:11373, updateCacheTime:1796448960,
}}};
const moment = {data:{moment:{uid:456,videoInfo:{uid:456,actorUid:456,vid:123456,definitions:[
  {m3u8:`${recording}/low.m3u8`,height:360,definition:350},
  {m3u8:`${recording}/max.m3u8`,height:1080,definition:4000},
  {m3u8:`${recording}/high.m3u8`,height:720,definition:1300},
  {m3u8:'https://videoal-platform.cdn.huya.com.evil.invalid/vhuya/danmu/liverecord/456/wrong.m3u8',height:4320},
]}}}};

test('Huya replay uses the verified creator and video ID, official playback time, and descending quality', async () => {
  const called = [];
  let clock = now;
  const resolve = createHuyaProgrammeResolver(async (url, options) => {
    called.push(url);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return Response.json(url===profileUrl ? replay : moment);
  }, () => clock);
  const [first, second] = await Promise.all([resolve(),resolve()]);
  assert.deepEqual(called, [profileUrl,momentUrl]);
  assert.equal(first, second);
  assert.deepEqual(first, {state:'replay',id:'123456',asOf:1796448960000,position:11373,sources:[
    {url:`${recording.replace('http:', 'https:')}/max.m3u8`,height:1080,bitrate:4000},
    {url:`${recording.replace('http:', 'https:')}/high.m3u8`,height:720,bitrate:1300},
    {url:`${recording.replace('http:', 'https:')}/low.m3u8`,height:360,bitrate:350},
  ]});
  assert.equal(await resolve(), first);
  assert.equal(called.length, 2);
  clock += 13_000;
  await resolve();
  assert.deepEqual(called, [profileUrl,momentUrl,profileUrl,momentUrl]);
});

test('Huya rejects mismatched replay owners and retains the public replay status if the second API fails', async () => {
  const other = structuredClone(moment);
  other.data.moment.uid = 678;
  for (const response of [Response.json(other), new Response(null, {status:500})]) {
    const resolve = createHuyaProgrammeResolver(async url => url===profileUrl ? Response.json(replay) : response, () => now);
    assert.deepEqual(await resolve(), {state:'replay',id:'123456',asOf:1796448960000,position:11373,sources:[]});
  }
});

test('Huya live upgrades official playlists to HTTPS and preserves CDN, path, and query', async () => {
  const direct = 'https://hs.hls.huya.com/src/live.m3u8?signature=verbatim%2B';
  const upgraded = 'https://tx.hls.huya.com/huyalive/live.m3u8?ratio=0&signature=R%2b%2F';
  const resolve = createHuyaProgrammeResolver(async () => Response.json({data:{
    realLiveStatus:'ON',liveData:{liveId:'abcd'},stream:{hls:{multiLine:[
      {url:direct},{url:upgraded.replace('https:', 'http:')},{url:'http://example.invalid/live.m3u8'},
    ]}},
  }}), () => now);
  assert.deepEqual(await resolve(), {state:'live',id:'abcd',asOf:now,position:null,sources:[
    {url:direct,height:0,bitrate:0},{url:upgraded,height:0,bitrate:0},
  ]});
});

test('Huya selects advertised H264 qualities in descending order and keeps the unmodified fallback', async () => {
  const hs = 'https://hs.hls.huya.com/src/stream.m3u8?wsSecret=a%2b%25&ratio=';
  const tx = 'https://tx.hls.huya.com/huyalive/stream.m3u8?wsSecret=a%2b%25&ratio=';
  const base = 'https://al.hls.huya.com/src/stream.m3u8?wsSecret=a%2b%25';
  const qualities = [
    ['超清',2000],['会员蓝光',16000],['蓝光4M',4000],['蓝光8M',0],
    ['蓝光12M',12000,{iNeedLogin:1}],['蓝光10M',10000,{iCodecType:1}],
  ];
  const profile = {data:{realLiveStatus:'ON',liveData:{liveId:'free'},stream:{hls:{
    multiLine:[{url:`${tx}2000&t=102`},{url:`${hs}2000&t=102`},{url:base}],
    rateArray:qualities.map(([sDisplayName,iBitRate,limits]) => ({sDisplayName,iBitRate,iCompatibleFlag:0,iCodecType:0,...limits})),
  }}}};
  const resolve = createHuyaProgrammeResolver(async () => Response.json(profile), () => now);
  assert.deepEqual((await resolve()).sources, [0,4000,2000].flatMap(bitrate =>
    [hs,tx].map(url => ({url:`${url}${bitrate}&t=102`,height:0,bitrate})))
    .concat({url:base,height:0,bitrate:0}));

  profile.data.isRoomPay = 1;
  const limited = createHuyaProgrammeResolver(async () => Response.json(profile), () => now);
  assert.deepEqual((await limited()).sources, []);
});

const streamPath = '/src/333393123-333393123-1431912559996305408-666909702-10057-A-0-1-imgplus.flv';
const hlsUrl = 'https://hs.hls.huya.com/src/stream.m3u8?ratio=0';
function flvUrl(expiresAt = now + 120000) {
  return 'http://hs.flv.huya.com' + streamPath +
    '?wsSecret=fixture%2b%2F&wsTime=' + Math.floor(expiresAt / 1000).toString(16) + '&fm=test%3D%3D';
}
function liveProfile(url) {
  return {data:{realLiveStatus:'ON',liveData:{uid:333393123,profileRoom:'10188',liveId:'session'},stream:{
    flv:{multiLine:[{url}]}, hls:{multiLine:[{url:hlsUrl}]},
  }}};
}
function once(profile) {
  return createHuyaProgrammeResolver(async () => Response.json(profile), () => now)();
}

test('official DANK1NG FLV keeps its query intact and exposes its expiry', async () => {
  const url = flvUrl();
  const profile = liveProfile(url);
  profile.data.stream.flv.multiLine.push({url});
  const expected = {url:url.replace('http:', 'https:'),format:'flv',height:0,bitrate:0,expiresAt:now+120000};
  assert.deepEqual((await once(profile)).sources, [expected,{url:hlsUrl,height:0,bitrate:0}]);
  profile.data.stream.flv.multiLine = [];
  assert.deepEqual((await once(profile)).sources, [{url:hlsUrl,height:0,bitrate:0}]);
});

test('FLV rejects unsafe locations, signatures, expired sources and unrelated profiles', async () => {
  const url = flvUrl();
  for (const invalid of [
    url.replace('http:', 'ftp:'), url.replace('hs.flv.huya.com','hs.flv.huya.com.evil.invalid'),
    url.replace('hs.flv.huya.com','name@hs.flv.huya.com'),url.replace('hs.flv.huya.com','hs.flv.huya.com:123'),
    url.replace('333393123-333393123','333393123-999999999'),url.replace('/src/', '/other/'),
    flvUrl(now-1000),flvUrl(now+8000),url+'&wsTime=ffffffff',url.replace(/wsTime=[^&]+/, 'wsTime=invalid'),
    url+'&wsSecret=other',url.replace('fixture%2b%2F',''),url.replace(/&wsTime=[^&]+/,''),url+'#part',
    url+'\n'+url,
  ]) assert.deepEqual((await once(liveProfile(invalid))).sources,[{url:hlsUrl,height:0,bitrate:0}],invalid);
  for (const mutate of [
    p => {p.data.liveData.uid = 42;}, p => {delete p.data.liveData.uid;},
    p => {p.data.realLiveStatus = 'OFF';}, p => {p.data.realLiveStatus = 'REPLAY';},
    p => {p.data.liveData.profileRoom = 100;},
  ]) {
    const profile=liveProfile(url);mutate(profile);
    assert.ok(!(await once(profile)).sources.some(s=>s.format==='flv'));
  }
});

test('explicit access limits never hand out direct live or replay media', async () => {
  for (const mutate of [
    p => {p.data.isRoomPay = true;}, p => {p.data.liveData.isSecret = 1;},
    p => {p.data.liveData.isWatchTogetherVip = '1';}, p => {p.data.liveData.roomLimit = 2;},
    p => {p.data.liveData.isTrial = true;}, p => {p.data.liveData.isPreviewOnly = true;},
    p => {p.data.realLiveStatus = 'REPLAY';p.data.isRoomPay = true;},
  ]) {
    const profile=liveProfile(flvUrl());mutate(profile);
    const info=await once(profile);
    assert.equal(info.state,'restricted');
    assert.deepEqual(info.sources,[]);
  }
  const profile=liveProfile(flvUrl());
  profile.data.stream.flv.multiLine[0].isTrial=true;
  profile.data.stream.hls.rateArray=[{sDisplayName:'会员蓝光',iBitRate:0,iCodecType:0,iCompatibleFlag:0,iNeedVip:1}];
  assert.deepEqual((await once(profile)).sources,[]);
  for (const status of [401,403]) {
    const resolve=createHuyaProgrammeResolver(async()=>new Response(null,{status}),()=>now);
    assert.deepEqual(await resolve(),{state:'restricted',id:'',asOf:now,position:null,sources:[]});
  }
});

test('fresh lookups bypass regular cache after a short shared cooldown and coalesce in flight', async () => {
  let clock=now, calls=0, release;
  const resolve=createHuyaProgrammeResolver(async()=> {
    calls++;
    const url=flvUrl(clock+120000);
    if (calls === 2) await new Promise(done => {release=done;});
    return Response.json(liveProfile(url));
  },()=>clock);
  const first=await resolve({fresh:true});
  clock+=1000;
  assert.equal(await resolve({fresh:true}),first);
  clock+=2000;
  assert.equal(await resolve(),first);
  const updated=resolve({fresh:true});
  const batch=[resolve(),resolve({fresh:true})];
  assert.equal(calls,2);
  release();
  const next=await updated;
  assert.deepEqual(await Promise.all(batch),[next,next]);
  assert.notEqual(next.sources[0].url,first.sources[0].url);
});

test('normal cache cannot retain a source inside its startup margin', async () => {
  let calls=0, clock=now;
  const url=flvUrl(now+10000);
  const profile=liveProfile(url);
  profile.data.stream.hls.multiLine[0].url=hlsUrl+'&wsTime='+Math.floor((now+10000)/1000).toString(16);
  const resolve=createHuyaProgrammeResolver(async()=>{calls++;return Response.json(profile);},()=>clock);
  const first=await resolve();
  assert.equal(first.sources.length,2);
  assert.ok(first.sources.every(s=>s.expiresAt===now+10000));
  clock+=1999;
  assert.equal(await resolve(),first);
  clock+=1;
  assert.deepEqual((await resolve()).sources,[]);
  assert.equal(calls,2);
});

test('imminent links during cooldown are removed without another upstream call', async () => {
  let calls=0, clock=now;
  const profile=liveProfile(flvUrl(now+9000));
  const resolve=createHuyaProgrammeResolver(async()=>{calls++;return Response.json(profile);},()=>clock);
  assert.equal((await resolve()).sources.length,2);
  clock+=1000;
  assert.deepEqual((await resolve({fresh:true})).sources,[{url:hlsUrl,height:0,bitrate:0}]);
  assert.equal(calls,1);
});

test('each entry signs a fresh public FLV URL, including concurrent cache hits', async () => {
  const expiry=Math.floor((now+120000)/1000).toString(16);
  const fm=Buffer.from('fixture_$0_$1_$2_$3').toString('base64');
  const line={sFlvUrl:'http://al.flv.huya.com/src',sStreamName:streamPath.split('/').at(-1).slice(0,-4),
    sFlvUrlSuffix:'flv',sFlvAntiCode:`fm=${encodeURIComponent(fm)}&wsTime=${expiry}&ctype=huya_live&fs=bgct`};
  const page=(room={state:'ON',isOn:true,isPayRoom:0},item=line)=>
    `var TT_ROOM_DATA = ${JSON.stringify(room)};\nvar hyPlayerConfig = {stream: ${JSON.stringify({data:[{gameLiveInfo:{uid:333393123},gameStreamInfoList:[item]}]})} };`;
  let calls=0, clock=now;
  const resolve=createResolver(async url=>{
    if(url==='https://www.huya.com/10188'){calls++;return new Response(page());}
    return Response.json(liveProfile(flvUrl()));
  },()=>clock);
  const [a,b]=await Promise.all([resolve({fresh:true}),resolve({fresh:true})]);
  assert.equal(calls,1);
  for(const info of [a,b]) {
    assert.equal(info.signedPage,undefined);
    const source=info.sources[0], url=new URL(source.url), q=url.searchParams;
    assert.equal(url.hostname,'al.flv.huya.com');assert.equal(source.expiresAt,now+120000);
    const md5=s=>createHash('md5').update(s).digest('hex');
    assert.equal(q.get('wsSecret'),md5(`fixture_${q.get('u')}_${line.sStreamName}_${md5(`${q.get('seqid')}|huya_live|100`)}_${expiry}`));
  }
  clock++;
  const next=await resolve({fresh:true});
  assert.notEqual(a.sources[0].url,next.sources[0].url);
  const restrictedResolver=createResolver(async url=>url==='https://www.huya.com/10188'
    ? new Response(page({state:'ON',isOn:true,isPayRoom:1})) : Response.json(liveProfile(flvUrl())),()=>now);
  assert.equal((await restrictedResolver({fresh:true})).sources[0].url,flvUrl().replace('http:','https:'));
});

test('createHuyaRoomResolver resolves numeric and vanity Huya rooms anonymously and enforces boundaries', async () => {
  const expiry = Math.floor((now + 120000) / 1000).toString(16);
  const fm = Buffer.from('roomkey_$0_$1_$2_$3').toString('base64');
  const streamName = '660000-660000-customstream-imgplus';
  const line = {
    sFlvUrl: 'http://tx.flv.huya.com/huyalive',
    sStreamName: streamName,
    sFlvUrlSuffix: 'flv',
    sFlvAntiCode: `fm=${encodeURIComponent(fm)}&wsTime=${expiry}&ctype=huya_live&fs=bgct`,
  };
  const customPage = (room, item = line) =>
    `var TT_ROOM_DATA = ${JSON.stringify(room)};\nvar hyPlayerConfig = {stream: ${JSON.stringify({data: [{gameLiveInfo: {uid: 8888, liveId: 'live888'}, gameStreamInfoList: [item]}]})} };`;
  const hls = 'https://hs.hls.huya.com/huyalive/custom.m3u8?ratio=0';
  const customProfile = {
    data: {
      realLiveStatus: 'ON',
      liveData: {uid: 8888, profileRoom: '660000', liveId: 'live888'},
      stream: {hls: {multiLine: [{url: hls}]}},
    },
  };

  let calls = 0;
  const resolveRoom = createHuyaRoomResolver(async url => {
    calls++;
    if (url === 'https://www.huya.com/660000') {
      return new Response(customPage({state: 'ON', isOn: true, isPayRoom: 0, profileRoom: 660000}));
    }
    if (url === 'https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=660000') {
      return Response.json(customProfile);
    }
    if (url === 'https://www.huya.com/lpl') {
      return new Response(customPage({state: 'ON', isOn: true, isPayRoom: 0, profileRoom: 660000}));
    }
    if (url === 'https://www.huya.com/offline123') {
      return new Response(customPage({state: 'OFF', isOn: false}));
    }
    if (url === 'https://www.huya.com/vip999') {
      return new Response(customPage({state: 'ON', isOn: true, isPayRoom: 1}));
    }
    return new Response(null, {status: 404});
  }, () => now);

  const numeric = await resolveRoom('660000');
  assert.equal(numeric.state, 'live');
  assert.equal(numeric.id, 'live888');
  assert.equal(numeric.sources.length, 2);
  assert.equal(new URL(numeric.sources[0].url).hostname, 'tx.flv.huya.com');
  assert.equal(numeric.sources[1].url, hls);

  // Cached hit avoids upstream calls
  await resolveRoom('660000');
  assert.equal(calls, 2);

  // Vanity slug room resolves TT_ROOM_DATA + profileRoom
  const vanity = await resolveRoom('lpl');
  assert.equal(vanity.state, 'live');
  assert.equal(new URL(vanity.sources[0].url).pathname, `/huyalive/${streamName}.flv`);

  // Offline, restricted, and invalid IDs
  assert.equal((await resolveRoom('offline123')).state, 'offline');
  assert.equal((await resolveRoom('vip999')).state, 'restricted');
  assert.equal((await resolveRoom('../bad')).state, 'unknown');
});
