import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHistogram } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';

// Optional sustained load after ingress admission. Use compact counters rather than retaining
// every message, so the load generator can consume several million deliveries without steady growth.
export async function exerciseIngress(peers, welcomes, seconds) {
  const ids = new Map(welcomes.map((hello,i) => [hello.selfId, i]));
  const yaw = welcomes[0].stateBatch.fields.indexOf('yaw') + 1;
  const source = welcomes[0].selfId;
  const listeners = peers.length - 1;
  const latency = createHistogram();
  const samples = peers.map(() => ({ pcm: 0, lastPcm: 0, chat: 0, pings: 0,
    states: new Uint32Array(peers.length), last: new Uint32Array(peers.length) }));
  const sent = [0];
  let subscriptions = 0, audio = 0, chats = 0, packets = 0, bytes = 0;
  peers.forEach((ws,i) => {
    const sample = samples[i];
    ws.on('ping', () => sample.pings++);
    ws.on('message', (data, binary) => {
      if (binary) {
        assert.notEqual(i, 0);
        assert.equal(data.length, 36 + 1280);
        assert.equal(data.toString('ascii', 0, 36), source);
        const sequence = data.readUInt32LE(36);
        assert.ok(sequence > sample.lastPcm);
        sample.lastPcm = sequence;
        sample.pcm++;
        return;
      }
      const now = performance.now();
      const event = JSON.parse(data);
      if (event.type === 'voice-fallback' && event.enabled && !i) subscriptions++;
      if (event.type === 'chat') sample.chat++;
      if (event.type !== 'states') return;
      packets++;
      bytes += data.length;
      for (const row of event.rows) {
        const sender = ids.get(row[0]), sequence = Math.round(row[yaw] * 100000);
        assert.notEqual(i, sender);
        assert.ok(sequence > sample.last[sender] && sequence < sent.length);
        sample.last[sender] = sequence;
        sample.states[sender]++;
        latency.record(Math.max(1, Math.round((now - sent[sequence]) * 1000)));
      }
    });
    ws.send(JSON.stringify({ type: 'state-batch', version: 1 }));
    if (i) ws.send(JSON.stringify({ type: 'voice-fallback', to: source, enabled: true }));
  });
  const ping = () => Promise.all(peers.map(ws => {
    const pong = once(ws, 'pong', { signal: AbortSignal.timeout(5000) });
    ws.ping();
    return pong;
  }));
  await ping();
  await ping();
  assert.equal(subscriptions, listeners);
  const start = performance.now();
  const pcm = setInterval(() => {
    const frame = Buffer.alloc(36 + 1280);
    frame.write(welcomes[0].pcmFanoutId);
    frame.writeUInt32LE(++audio, 36);
    peers[0].send(frame);
  }, 40);
  try {
    while (performance.now() - start < seconds * 1000) {
      const seq = sent.length;
      const state = JSON.stringify({ type: 'state', state: { x: 1.5, z: 2, yaw: seq / 100000, gazeX: Math.sin(seq / 10) } });
      sent.push(performance.now());
      for (const ws of peers) ws.send(state);
      if (seq % 50 === 1) peers.at(-1).send(JSON.stringify({ type: 'chat', text: 'round-' + ++chats }));
      await wait(70);
    }
  } finally {
    clearInterval(pcm);
  }
  await ping();
  await wait(100);
  await ping();
  const rounds = sent.length - 1;
  const totalPcm = samples.reduce((n, item) => n + item.pcm, 0);
  for (const [i, sample] of samples.entries()) {
    assert.equal(sample.chat, chats);
    if (i) assert.ok(sample.pcm >= audio * .95);
    for (const [sender, count] of sample.states.entries()) {
      if (sender === i) continue;
      assert.ok(count >= rounds * .99, 'missing more than 1% of state changes');
      // All receivers must agree, including on any input rejected by the 35 ms server guard.
      assert.equal(count, samples[(sender + 1) % peers.length].states[sender]);
    }
  }
  return { seconds, rounds, packets, bytes, poses: latency.count, expectedPoses: rounds * listeners * peers.length,
    p95Ms: latency.percentile(95) / 1000, p99Ms: latency.percentile(99) / 1000,
    pcm: totalPcm, expectedPcm: audio * listeners, chatDeliveries: chats * peers.length,
    minHeartbeats: Math.min(...samples.map(s => s.pings)) };
}
