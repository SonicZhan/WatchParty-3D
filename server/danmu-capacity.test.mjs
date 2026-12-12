import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createHuyaDanmu } from './huya-danmu.mjs';
import { createBiliDanmu } from './bili-advent.mjs';
import { createDanmuHub } from './danmu-sse.mjs';

function open(danmu, group, until = Date.now() + 60_000) {
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0, writableEnded: false, data: [],
    writeHead(code) { this.status = code; },
    write(chunk) { this.data.push(chunk); },
    end() { this.writableEnded = true; this.emit('close'); },
  });
  danmu.route(req, res, { group, until });
  return res;
}

for (const [name, create] of [['Huya', createHuyaDanmu], ['Bilibili', createBiliDanmu]]) {
  test(name + ' admits a full room and overlapping reconnects without losing the upstream', async t => {
    let capacity = 12;
    const sockets = [];
    const danmu = create({
      getCapacity: () => capacity,
      makeClient: () => ({
        xapiSpi: async () => ({ data: { b_3: 'fixture' } }),
        cookies: new Map(),
        xliveGetDanmuInfo: async () => ({ data: { token: 'fixture' } }),
      }),
      makeSocket: () => {
        const socket = Object.assign(new EventEmitter(), {
          addEventListener(event, handler) { this.on(event, handler); },
          close() { this.closed = true; },
          terminate() { this.closed = true; },
        });
        sockets.push(socket);
        return socket;
      },
    });
    t.after(() => danmu.close());
    const original = Array.from({ length: 12 }, (_, i) => open(danmu, i + '-viewer'));
    capacity = 50;
    for (let i = 12; i < 50; i++) original.push(open(danmu, i + '-viewer'));
    assert.equal(original.filter(r => r.status === 200).length, 50);
    const rejoined = original.map((_, i) => open(danmu, i + '-viewer'));
    assert.ok(rejoined.every(r => r.status === 200));
    assert.equal(open(danmu, 'overflow').status, 503);
    await new Promise(setImmediate);
    assert.equal(sockets.length, 1);
    danmu.publish('room-wide');
    assert.ok([...original, ...rejoined].every(r => r.data.at(-1) === 'data: {"content":"room-wide"}\n\n'));
    original[0].emit('close');
    assert.equal(open(danmu, 'replacement').status, 200);
    danmu.revokeGroup('1-viewer');
    assert.ok(original[1].writableEnded && rejoined[1].writableEnded);
    assert.equal(rejoined[2].writableEnded, false);
    danmu.publish('after-revoke');
    assert.equal(rejoined[1].data.length, 2);
    assert.equal(rejoined[2].data.length, 3);
    assert.equal(open(danmu, 'retry-a').status, 200);
    assert.equal(open(danmu, 'retry-b').status, 200);
    assert.equal(open(danmu, 'overflow-again').status, 503);
    danmu.close();
    assert.ok(rejoined.every(r => r.writableEnded));
    assert.ok(sockets[0].closed);
  });
}

test('expired and backlogged SSE responses do not affect healthy readers', async t => {
  const hub = createDanmuHub({ connect() {}, stop() {} });
  t.after(() => hub.close());
  const expired = open(hub, 'expired', Date.now() + 5);
  const slow = open(hub, 'slow');
  const live = open(hub, 'live');
  await wait(25);
  assert.ok(expired.writableEnded);
  slow.writableLength = 65536;
  hub.publish('first');
  assert.equal(expired.data.length, 1);
  assert.equal(slow.data.length, 1);
  assert.equal(live.data.length, 2);
  slow.writableLength = 0;
  hub.publish('second');
  assert.equal(slow.data.length, 2);
  assert.equal(slow.data.at(-1), live.data.at(-1));
});
