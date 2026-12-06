import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {resolveBiliAdvent} from './bili-advent.mjs';
test('original HLS is given to the room without sending account cookies to the browser',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'advent-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(path.join(dir,'bili-auth'));await writeFile(path.join(dir,'bili-auth','session.json'),JSON.stringify({SESSDATA:'private-test-cookie'}));
 let header;
 const make=qn=>async (url,opts)=>{header=opts.headers.Cookie;assert.equal(new URL(url).searchParams.get('qn'),'10000');return {ok:true,json:async()=>({code:0,data:{live_status:1,playurl_info:{playurl:{stream:[{protocol_name:'http_hls',format:[{format_name:'fmp4',codec:[{codec_name:'avc',current_qn:qn,base_url:'/live/index.m3u8',url_info:[{host:'https://cdn.bilivideo.com',extra:'?sign=fake'}]}]}]}]}}}})};};
 const result=await resolveBiliAdvent({dataDir:dir,fetcher:make(10000)});
 assert.equal(header,'SESSDATA=private-test-cookie');assert.equal(result.state,'live');assert.ok(result.url.startsWith('https://cdn.bilivideo.com/'));assert.ok(!JSON.stringify(result).includes('private-test-cookie'));
 assert.deepEqual(await resolveBiliAdvent({dataDir:dir,fetcher:make(250)}),{state:'unavailable'});
});
