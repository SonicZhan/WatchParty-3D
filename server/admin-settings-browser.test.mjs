import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

test('room settings verify, apply the acknowledged channel, and relock even during a pending unlock', {timeout:15000}, async t => {
  const executable = process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!existsSync(executable)) return t.skip('Set CHROME_BIN to a Chromium browser');
  const directory = await mkdtemp(path.join(os.tmpdir(),'guansai-admin-settings-'));
  t.after(() => rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const read = name => readFile(new URL(`../${name}`,import.meta.url),'utf8');
  const [index,settings] = await Promise.all([read('index.html'),read('settings.js')]);
  const script = String.raw`
    const get = id => document.getElementById(id);
    const assert = (state,reason) => { if (!state) throw Error(reason); };
    const next = () => new Promise(resolve => setTimeout(resolve,40));
    const pending = [];
    window.fetch = (url,options) => new Promise(resolve => pending.push({url,options,resolve}));
    function respond(index,action,status,body,method='POST') {
      assert(pending[index], 'missing '+action+' request '+index+' after '+pending.length);
      const {url,options,resolve} = pending[index];
      assert(url==='/api/admin/'+action,'wrong admin endpoint: '+url);
      assert(options.method===method && options.credentials==='include','missing same-origin admin credentials');
      resolve({status,ok:status===200,json:async()=>body});
    }
    (async () => {
      const admin = get('room-admin-dialog');
      const password = get('room-admin-password');
      const channel = get('room-admin-channel');
      const form = get('room-admin-channel-form');
      const status = get('room-admin-status');
      const entry = get('open-room-admin');
      get('open-settings').click();
      assert(get('settings-dialog').open,'personal settings did not open');
      assert(!get('station-channel'),'a direct switch still exists in watch tools');
      entry.click();
      await next();
      respond(0,'status',200,{ok:true,unlocked:false,channel:'zh'},'GET');
      await next();
      assert(admin.open && form.hidden,'channel controls shown before authentication');
      password.value='test-invalid';
      get('room-admin-verify').click();
      await next();
      respond(1,'unlock',401);
      await next();
      assert(form.hidden && status.textContent.includes('密码'),'incorrect passwords should stay locked');
      assert(password.value==='','password was retained');
      password.value='test-valid';
      get('room-admin-verify').click();
      await next();
      respond(2,'unlock',429);
      await next();
      assert(form.hidden && status.textContent.includes('稍后'),'rate limit not displayed');
      window.cinemaRoomChannel='en';
      window.dispatchEvent(new CustomEvent('cinema-room-channel',{detail:{channel:'en'}}));
      password.value='test-valid';
      get('room-admin-verify').click();
      await next();
      respond(3,'unlock',200,{ok:true});
      await next();
      assert(!form.hidden && channel.value==='en','unlock did not use the room snapshot');
      channel.value='bili1883358196';
      get('room-admin-apply').click();
      await next();
      assert(JSON.parse(pending[4].options.body).channel==='bili1883358196','wrong channel sent');
      assert(!status.textContent.includes('已切换'),'reported success before acknowledgment');
      respond(4,'channel',200,{ok:true,channel:'bili1883358196'});
      await next();
      assert(channel.value==='bili1883358196' && status.textContent.includes('已切换'),'acknowledgment was not reflected');
      // Closing and reopening preserves persistent admin authorization without asking for password again!
      get('room-admin-close').click();
      await next();
      entry.click();
      await next();
      respond(5,'status',200,{ok:true,unlocked:true,channel:'bili1883358196'},'GET');
      await next();
      assert(admin.open && !form.hidden,'reopening should stay unlocked via persistent admin status');
      // Explicit lock button revokes persistent admin access.
      get('room-admin-lock').click();
      await next();
      respond(6,'lock',200,{ok:true});
      await next();
      assert(admin.open && form.hidden,'explicit lock must hide channel controls');
      get('report').textContent='passed';
    })().catch(error => {get('report').textContent=error.message;});
  `;
  const fixture = path.join(directory,'settings.html');
  const html = index.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('</body>',
    `<pre id="report"></pre><script>${settings}</script><script>${script}</script></body>`);
  await writeFile(fixture,html);
  const {stdout} = await promisify(execFile)(executable,[
    '--headless=new','--disable-background-networking','--no-first-run','--virtual-time-budget=2000',
    '--user-data-dir='+path.join(directory,'profile'),'--dump-dom',pathToFileURL(fixture).href,
  ],{windowsHide:true,timeout:10000});
  assert.equal(stdout.match(/<pre id="report">([^<]*)<\/pre>/)?.[1],'passed');
});
