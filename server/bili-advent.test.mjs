import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {
  clearBiliSession,
  createBiliDanmu,
  createBiliStreamResolver,
  extractSessdata,
  getBiliSessionStatus,
  reencryptBiliSession,
  resolveBiliAdvent,
  resolveBiliStream,
  saveBiliSession,
} from './bili-advent.mjs';

test('original HLS is given to the room without sending account cookies to the browser',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'advent-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(path.join(dir,'bili-auth'));await writeFile(path.join(dir,'bili-auth','session.json'),JSON.stringify({SESSDATA:'private-test-cookie'}));
 let header;
 const make=qn=>async (url,opts)=>{header=opts.headers.Cookie;assert.equal(new URL(url).searchParams.get('qn'),'10000');return {ok:true,json:async()=>({code:0,data:{live_status:1,playurl_info:{playurl:{stream:[{protocol_name:'http_hls',format:[{format_name:'fmp4',codec:[{codec_name:'avc',current_qn:qn,base_url:'/live/index.m3u8',url_info:[{host:'https://cdn.bilivideo.com',extra:'?sign=fake'}]}]}]}]}}}})};};
 const result=await resolveBiliAdvent({dataDir:dir,fetcher:make(10000)});
 assert.equal(header,'SESSDATA=private-test-cookie');assert.equal(result.state,'live');assert.ok(result.url.startsWith('https://cdn.bilivideo.com/'));assert.ok(!JSON.stringify(result).includes('private-test-cookie'));
 assert.deepEqual(await resolveBiliAdvent({dataDir:dir,fetcher:make(250)}),{state:'unavailable'});
});

test('extractSessdata, saveBiliSession, getBiliSessionStatus, clearBiliSession, and resolveBiliStream behave safely', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bili-sess-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(extractSessdata('  abc123_xyz  '), 'abc123_xyz');
  assert.equal(extractSessdata('buvid3=foo; SESSDATA=secret_token%2C123; bili_jct=bar'), 'secret_token%2C123');
  assert.equal(extractSessdata('bad;value'), '');
  assert.equal(extractSessdata(''), '');

  assert.deepEqual(await getBiliSessionStatus(dir), { configured: false, uname: '', updatedAt: null });

  const saved = await saveBiliSession(dir, 'SESSDATA=demo_sess_999', { uname: 'TestUser' });
  assert.equal(saved.configured, true);
  assert.equal(saved.uname, 'TestUser');
  assert.equal(Object.hasOwn(saved, 'SESSDATA'), false);

  const fetcher = async url => {
    assert.equal(new URL(url).searchParams.get('room_id'), '21622811');
    return {
      ok: true,
      json: async () => ({
        code: 0,
        data: {
          live_status: 1,
          playurl_info: {
            playurl: {
              stream: [{
                protocol_name: 'http_hls',
                format: [{
                  format_name: 'fmp4',
                  codec: [
                    { codec_name: 'avc', current_qn: 400, base_url: '/live/hd.m3u8', url_info: [{ host: 'https://cdn.bilivideo.com', extra: '?qn=400' }] },
                    { codec_name: 'avc', current_qn: 10000, base_url: '/live/uhd.m3u8', url_info: [{ host: 'https://cdn.bilivideo.com', extra: '?qn=10000' }] },
                  ],
                }],
              }],
            },
          },
        },
      }),
    };
  };
  const stream = await resolveBiliStream({ roomId: '21622811', dataDir: dir, fetcher });
  assert.equal(stream.state, 'live');
  assert.equal(stream.qn, 10000);
  assert.match(stream.url, /uhd\.m3u8/);

  await clearBiliSession(dir);
  assert.deepEqual(await getBiliSessionStatus(dir), { configured: false, uname: '', updatedAt: null });
});

test('clearing the stream cache retires pending lookups without disturbing their replacement', {timeout:5000}, async t => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'bili-refresh-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await saveBiliSession(dir,'test-only');
  const first=Promise.withResolvers(), second=Promise.withResolvers();
  const started=Promise.withResolvers();
  let calls=0;
  const resolver=createBiliStreamResolver({dataDir:dir,fetcher:async()=>{
    calls++;
    if(calls===1)started.resolve();
    await (calls===1?first:second).promise;
    return {ok:true,json:async()=>({code:0,data:{live_status:1,playurl_info:{playurl:{stream:[
      {protocol_name:'http_hls',format:[{format_name:'fmp4',codec:[
        {codec_name:'avc',current_qn:10000,base_url:'/live/test.m3u8',url_info:[{host:'https://cdn.bilivideo.com',extra:''}]}
      ]}]}
    ]}}}})};
  }});
  const lookup=()=>resolver.resolveStream('21622811');
  const old=lookup();
  await started.promise;
  resolver.clearCache();
  const fresh=lookup();
  first.resolve();
  assert.deepEqual(await old,{state:'unavailable'});
  const coalesced=lookup();
  second.resolve();
  assert.equal((await fresh).state,'live');
  assert.deepEqual(await coalesced,await fresh);
  assert.deepEqual(await lookup(),await fresh);
  assert.equal(calls,2);
});

test('S15 encrypted SESSDATA at rest, S13 caching/coalescing, and S14 SSE cleanup', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bili-sec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const secret1 = Buffer.from('secret-key-one-0123456789abcdef01', 'utf8');
  const secret2 = Buffer.from('secret-key-two-0123456789abcdef02', 'utf8');
  await saveBiliSession(dir, 'SESSDATA=ultra_secret_token_42', { uname: 'EncUser', secret: secret1 });
  const disk = await readFile(path.join(dir, 'bili-auth', 'session.json'), 'utf8');
  assert.equal(disk.includes('ultra_secret_token_42'), false, 'plaintext SESSDATA must not be stored on disk');
  assert.match(disk, /aes-256-gcm/);

  assert.equal((await getBiliSessionStatus(dir, { secret: secret1 })).configured, true);
  assert.equal((await getBiliSessionStatus(dir, { secret: secret2 })).configured, false);

  assert.equal(await reencryptBiliSession(dir, secret1, secret2), true);
  assert.equal((await getBiliSessionStatus(dir, { secret: secret2 })).configured, true);

  // S13: TTL caching + concurrent request coalescing
  let upstreamCalls = 0;
  let clockNow = 1000;
  const resolver = createBiliStreamResolver({
    dataDir: dir,
    ttlMs: 12_000,
    now: () => clockNow,
    getSecret: () => secret2,
    fetcher: async () => {
      upstreamCalls++;
      await new Promise(r => setTimeout(r, 20));
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            live_status: 1,
            playurl_info: { playurl: { stream: [{ protocol_name: 'http_hls', format: [{ format_name: 'fmp4', codec: [{ codec_name: 'avc', current_qn: 10000, base_url: '/live/cached.m3u8', url_info: [{ host: 'https://cdn.bilivideo.com', extra: '' }] }] }] }] } },
          },
        }),
      };
    },
  });

  const [r1, r2, r3] = await Promise.all([
    resolver.resolveStream('21622811'),
    resolver.resolveStream('21622811'),
    resolver.resolveStream('21622811'),
  ]);
  assert.equal(upstreamCalls, 1, 'concurrent callers must coalesce into one upstream fetch');
  assert.equal(r1.state, 'live');
  assert.equal(r2.url, r1.url);
  assert.equal(r3.url, r1.url);

  clockNow += 5000;
  await resolver.resolveStream('21622811');
  assert.equal(upstreamCalls, 1, 'within TTL must use cached response');
  clockNow += 10000;
  await resolver.resolveStream('21622811');
  assert.equal(upstreamCalls, 2, 'after TTL must refresh');

  // S14: SSE revokeGroup & close() end streams and clean timers
  const danmu = createBiliDanmu({
    makeClient: () => ({
      cookies: new Map(),
      xapiSpi: async () => ({ data: { b_3: 'buvid' } }),
      xliveGetDanmuInfo: async () => ({ data: { token: 't' } }),
    }),
    makeSocket: () => Object.assign(new EventEmitter(), { addEventListener(event, fn) {this.on(event, fn);}, close() {} }),
  });
  const makeMockRes = () => {
    const res = new EventEmitter();
    res.destroyed = false;
    res.writableEnded = false;
    res.writableLength = 0;
    res.writeHead = () => {};
    res.write = () => {};
    res.end = () => { res.writableEnded = true; };
    return res;
  };
  const req1 = new EventEmitter(), res1 = makeMockRes();
  const req2 = new EventEmitter(), res2 = makeMockRes();
  danmu.route(req1, res1, { group: 'group-a', until: Date.now() + 60_000 });
  danmu.route(req2, res2, { group: 'group-b', until: Date.now() + 60_000 });
  danmu.revokeGroup('group-a');
  assert.equal(res1.writableEnded, true);
  assert.equal(res2.writableEnded, false);
  danmu.close();
  assert.equal(res2.writableEnded, true);
});
