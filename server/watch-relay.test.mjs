import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { localRoom } from './fixtures/local-room.mjs';

test('relay rejects stale publisher starts and returns precise backoff without consuming a sequence', { timeout: 15000 }, async t => {
  const { origin, child, hostRequest, login, join } = await localRoom(t, {
    preload: `
      Object.defineProperty(performance, 'now', {value: () => 1000});
      const realNow = Date.now;
      process.on('message', elapsed => {
        Date.now = () => realNow() + elapsed;
        process.send('advanced');
      });
    `,
  });
  const password = 'synthetic-stream-only';
  assert.equal((await hostRequest('screen-share/config', { transport: 'relay', allowClientShare: true, password })).status, 200);
  const cookie = await login();
  const { welcome, send, ws } = await join(cookie);
  const peerId = welcome.selfId;
  const post = (key, body) => fetch(origin + '/api/' + key, { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('screen-share/unlock', { password })).status, 200);
  const mime = 'video/webm;codecs=vp8';
  const { state } = await (await post('screen-share/start', { peerId })).json();
  assert.equal((await post('watch/start', { peerId, mime, sessionId: 'obsolete' })).status, 409);
  const start = await post('watch/start', { peerId, mime, sessionId: state.sessionId });
  assert.equal(start.status, 201);
  const { id, uploadKey, maxUploadBytes } = await start.json();
  const upload = (seq, body) => fetch(origin + '/api/watch/upload?id=' + id + '&seq=' + seq, {
    method: 'POST', body, headers: { origin, cookie, 'x-watch-key': uploadKey, 'content-type': 'application/octet-stream' },
  });
  // EBML header, segment and two valid Void elements, each upload exactly half the burst allowance.
  const sizedPart = (hex = '') => {
    const b = Buffer.alloc(maxUploadBytes), offset = b.write(hex, 'hex');
    b[offset] = 0xec;
    b.writeUIntBE(0x200000 + b.length - offset - 4, offset + 1, 3);
    return b;
  };
  assert.equal((await upload(0, sizedPart('1a45dfa3874282847765626d18538067ff'))).status, 200);
  const next = sizedPart();
  assert.equal((await upload(1, next)).status, 200);
  const limited = await upload(2, next);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '2');
  assert.deepEqual(await limited.json(), { error: 'upload_rate', retryAfterMs: 1200, nextSeq: 2 });
  const replace = key => fetch(origin + '/api/watch/start', { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/json', 'x-watch-key': key },
    body: JSON.stringify({ peerId, mime, sessionId: state.sessionId, replaceId: id }) });
  assert.equal((await replace('wrong-key')).status, 409);
  const swapped = await replace(uploadKey);
  assert.equal(swapped.status, 201);
  const replacement = await swapped.json();
  assert.notEqual(replacement.id, id);
  assert.notEqual(replacement.uploadKey, uploadKey);
  assert.equal((await replace(uploadKey)).status, 409);
  assert.equal((await upload(2, next)).status, 403);
  const noReset = await fetch(origin + '/api/watch/upload?id=' + replacement.id + '&seq=0', {
    method: 'POST', body: next, headers: { origin, cookie, 'x-watch-key': replacement.uploadKey,
      'content-type': 'application/octet-stream' },
  });
  assert.equal(noReset.status, 429, 'lowering bitrate must not replenish upload budget');
  const advanced = once(child, 'message');
  child.send(21000);
  await advanced;
  const watch = await (await fetch(origin + '/api/watch/status', { headers: { cookie } })).json();
  assert.equal(watch.active, false);
  const share = async () => (await (await hostRequest('state')).json()).screenShare;
  assert.equal((await share()).active, false, 'stale media must release the screen share while WebSocket is alive');
  const fresh = await post('screen-share/start', { peerId });
  assert.equal(fresh.status, 200);
  const pong = once(ws, 'pong');
  send({ type: 'screen-share-stop', sessionId: state.sessionId });
  ws.ping();
  await pong;
  assert.equal((await share()).active, true, 'late stop must not cancel the new share');
});
