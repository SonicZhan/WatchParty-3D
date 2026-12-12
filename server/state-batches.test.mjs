import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { localRoom } from './fixtures/local-room.mjs';
import { createStateBatches } from './state-batches.mjs';

async function drain(...clients) {
  await Promise.all(clients.map(({ ws }) => {
    const pong = once(ws, 'pong');
    ws.ping();
    return pong;
  }));
}

async function until(client, type) {
  while (!client.events.some(event => event.type === type)) await once(client.ws, 'message');
  return client.events.find(event => event.type === type);
}

test('one I/O turn sends one packet per receiver and preserves first, middle and last exclusions', async () => {
  const members = new Map();
  function make(id) {
    const frames = [];
    const member = { id, frames, ws: { send: (bytes, options) => {
      assert.equal(options.binary, false);
      frames.push(JSON.parse(bytes));
    } } };
    members.set(id, member);
    return member;
  }
  const a = make('A'), b = make('B'), c = make('C'), viewer = make('V'), old = make('old');
  const output = createStateBatches({ members, fields: ['yaw'], canSend: () => true });
  for (const peer of [a,b,c,viewer]) output.enable(peer,1);
  for (const [index, peer] of [a,b,c].entries()) output.publish(peer, { yaw: index / 3 });
  assert.equal(old.frames.length, 3);
  assert.equal(viewer.frames.length, 0);
  await new Promise(setImmediate);
  const rows = [['A',0],['B',1/3],['C',2/3]];
  for (const peer of [a,b,c,viewer]) {
    assert.deepEqual(peer.frames, [{ type:'states', rows:rows.filter(([id]) => id !== peer.id) }]);
  }
  output.publish(a, { yaw: .45 });
  output.publish(a, { yaw: .75 });
  output.enable(old,1);
  assert.deepEqual(viewer.frames.slice(1).map(f => f.rows[0][1]), [.45,.75]);
  assert.deepEqual(old.frames.slice(3).map(f => f.state.yaw), [.45,.75]);
  output.publish(c, { yaw: 1 });
  output.remove(b);
  output.flush();
  assert.equal(old.frames.at(-1).type,'states');
  assert.equal(b.frames.length,3);
});

test('negotiated pose packets preserve values and event order for mixed clients, without self echo',
  { timeout: 12000 }, async t => {
    const { join, login } = await localRoom(t);
    const [first, second, observer, old] = await Promise.all(['one', 'two', 'observer', 'legacy'].map(async n => join(await login(n))));
    const clients = [first, second, observer, old];
    const offer = first.welcome.stateBatch;
    assert.equal(offer?.version, 1);
    assert.deepEqual(offer.fields, ['x','z','yaw','speed','stride','seated','heldTicket','ticketShow','ticketInspect',
      'jumpHeight','jump','cheer','turn','headTurn','stopPulse','crouch','speech','gazeX','gazeY','item','raised']);
    for (const c of clients) c.send({ type: 'state-batch', version: c === old ? 2 : 1 });
    await drain(...clients);
    for (const c of clients) c.events.length = 0;
    const pose = { x: 1.234567891234567, z: 2, yaw: Math.PI / 7, speed: 123, speech: .5, turn: .12,
      item: 'lightboard', raised: true, ticketInspect: .123, heldTicket: 1, crouch: .7, jumpHeight: 3 };
    first.send({ type: 'state', state: pose });
    first.send({ type: 'seat', seat: null, requestId: 1001 });
    await Promise.all(clients.map(c => until(c, 'seat')));
    assert.deepEqual(first.events.map(e => e.type), ['seat']);
    assert.deepEqual(observer.events.map(e => e.type), ['states', 'seat']);
    assert.deepEqual(old.events.map(e => e.type), ['state', 'seat']);
    const [row] = observer.events[0].rows;
    const state = Object.fromEntries(offer.fields.map((name, i) => [name, row[i + 1]]));
    assert.equal(row[0], first.welcome.selfId);
    assert.deepEqual(state, old.events[0].state);
    assert.equal(state.speed, 8);
    assert.equal(state.jumpHeight, 0);
    for (const key of ['x', 'z', 'yaw', 'item', 'raised', 'speech', 'turn', 'crouch']) assert.equal(state[key], pose[key]);
    for (const c of clients) c.events.length = 0;
    second.send({ type: 'state', state: { ...pose, yaw: 1.2 } });
    second.send({ type: 'chat', text: 'ordered' });
    await until(observer, 'chat');
    assert.deepEqual(observer.events.map(e => e.type), ['states', 'chat']);
    assert.equal(observer.events[0].rows[0][0], second.welcome.selfId);
    observer.events.length = 0;
    old.send({ type: 'state', state: pose });
    old.ws.close();
    await until(observer, 'peer-leave');
    assert.deepEqual(observer.events.map(e => e.type), ['states', 'peer-leave']);
    assert.equal(observer.events[0].rows[0][0], old.welcome.selfId);
    const fresh = await join(await login('fresh'));
    const snapshot = fresh.welcome.peers.find(p => p.id === first.welcome.selfId);
    assert.equal(snapshot.state.yaw, pose.yaw);
    assert.equal(snapshot.seat, null);
    assert.ok(!fresh.welcome.peers.some(p => p.id === old.welcome.selfId));
  });

test('a slow batch receiver is disconnected without losing updates for other viewers', { timeout: 10000 }, async t => {
  const preload = `
    import { createRequire } from 'node:module';
    const { WebSocketServer } = createRequire(process.argv[1])('ws');
    const emit = WebSocketServer.prototype.emit;
    WebSocketServer.prototype.emit = function(type, socket, user, ...rest) {
      if (type === 'connection' && user.name === 'slow') {
        process.once('message', () => {
          Object.defineProperty(socket, 'bufferedAmount', { value: 512 * 1024 + 1 });
          process.send('slow');
        });
      }
      return emit.call(this, type, socket, user, ...rest);
    };
  `;
  const { join, login, child } = await localRoom(t, { preload });
  const sender = await join(await login('sender'));
  const slow = await join(await login('slow'));
  const viewer = await join(await login('viewer'));
  for (const c of [slow, viewer]) c.send({ type: 'state-batch', version: 1 });
  await drain(slow, viewer);
  const marked = once(child, 'message');
  child.send('start');
  await marked;
  const closed = once(slow.ws, 'close');
  sender.send({ type: 'state', state: { x: 1, z: 2, yaw: .123 } });
  const packet = await until(viewer, 'states');
  assert.deepEqual(packet.rows[0].slice(0, 4), [sender.welcome.selfId, 1, 2, .123]);
  assert.equal((await closed)[0], 1006);
  assert.equal((await until(viewer, 'peer-leave')).id, slow.welcome.selfId);
  assert.equal(viewer.ws.readyState, 1);
});
