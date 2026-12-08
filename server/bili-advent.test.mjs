import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {
  clearBiliSession,
  extractSessdata,
  getBiliSessionStatus,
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
