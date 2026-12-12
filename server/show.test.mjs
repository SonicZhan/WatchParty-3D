import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { localRoom } from './fixtures/local-room.mjs';

// Hold the first disk read open deterministically. Expose only operation names, never file contents.
const preload = `
  import fs from 'node:fs';
  import fsp from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  import { once } from 'node:events';
  const sync = fs.readFileSync, read = fsp.readFile, stat = fsp.stat;
  let held = true;
  const show = name => String(name).endsWith('show.json');
  fs.readFileSync = function(name, ...args) {
    if (show(name)) process.send('sync');
    return sync(name, ...args);
  };
  fsp.readFile = async function(name, ...args) {
    if (show(name)) {
      process.send('read');
      if (held) { await once(process, 'message'); held = false; }
    }
    return read(name, ...args);
  };
  fsp.stat = async function(name, ...args) {
    const info = await stat(name, ...args);
    if (show(name)) process.send('stat');
    return info;
  };
  syncBuiltinESMExports();
`;

test('show reads leave HTTP responsive, share work, and recheck session and capacity on admission',
  { timeout: 12000 }, async t => {
    const { origin, child, data, login, join, hostRequest } = await localRoom(t, { capacity: 1, preload });
    const file = path.join(data, 'show.json');
    const replace = async text => {
      await writeFile(file + '.new', text);
      await rename(file + '.new', file);
    };
    const initial = { showName: 'Final', showNumber: '042' };
    await replace(JSON.stringify(initial));
    const ops = [];
    child.on('message', op => ops.push(op));
    const revoked = await login('first'), valid = await login('other');
    const first = join(revoked);
    while (!ops.includes('read') && !ops.includes('sync')) await once(child, 'message');
    assert.ok(!ops.includes('sync'), 'show.json must not block the event loop');
    const waiting = [join(valid), join(valid)];
    while (ops.filter(o => o === 'stat').length < 3) await once(child, 'message');
    assert.equal((await fetch(origin + '/api/health')).status, 200);
    assert.equal((await fetch(origin + '/api/logout', { method: 'POST', headers: { origin, cookie: revoked } })).status, 200);
    child.send('release');
    assert.equal((await first).status, 401);
    const results = await Promise.all(waiting);
    assert.deepEqual(results.map(x => x.status).sort(), [101, 503]);
    const admitted = results.find(x => x.ws);
    assert.equal(admitted.welcome.ticket.showNumber, '042');
    const state = async () => (await hostRequest('state')).json();
    assert.deepEqual((await state()).show, initial);
    assert.equal(ops.filter(o => o === 'read').length, 1);
    assert.ok(!ops.includes('sync'));
    const close = once(admitted.ws, 'close');
    admitted.ws.close();
    await close;
    await replace(JSON.stringify({ ...initial, showNumber: '043' }));
    assert.equal((await state()).show.showNumber, '043');
    const updated = await hostRequest('show', { showName: 'Replay' });
    assert.equal(updated.status, 200);
    assert.deepEqual((await updated.json()).show, { showName: 'Replay', showNumber: '043' });
    await replace('{');
    assert.equal((await join(valid)).reason, 'Show Unavailable');
    await replace('{}');
    assert.equal((await join(valid)).reason, 'Show Unavailable');
    await unlink(file);
    assert.equal((await join(valid)).welcome.ticket.showNumber, '001');
  });
