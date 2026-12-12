// A state row is [peer ID, ...fields]. Text frames stay distinct from binary PCM.
// Only negotiated receivers see rows. Each sender's values are encoded once, without rounding.
export function createStateBatches({ members, fields, canSend }) {
  const offer = { version: 1, fields };
  const receivers = new Set();
  const positions = new Map();
  let body = '', timer;

  function flush() {
    if (!body) return;
    clearImmediate(timer);
    timer = undefined;
    const packet = rows => Buffer.from('{"type":"states","rows":[' + rows + ']}');
    let shared;
    for (const member of receivers) {
      const own = positions.get(member);
      if ((own && positions.size === 1) || !canSend(member)) continue;
      // Reuse the complete packet for spectators. For senders, skip their row and one comma.
      const data = own
        ? packet(own.start ? body.slice(0, own.start - 1) + body.slice(own.end) : body.slice(own.end + 1))
        : (shared ??= packet(body));
      member.ws.send(data, { binary: false });
    }
    body = '';
    positions.clear();
  }

  function publish(sender, state) {
    if (members.size < 2) return;
    if (receivers.size < members.size) {
      let legacy;
      for (const member of members.values()) {
        if (member === sender || receivers.has(member) || !canSend(member)) continue;
        legacy ??= Buffer.from(JSON.stringify({ type: 'state', id: sender.id, state }));
        member.ws.send(legacy, { binary: false });
      }
    }
    if (!receivers.size || (receivers.size === 1 && receivers.has(sender))) return;
    // Never overwrite a movement if the event loop was stalled for more than a tick.
    if (positions.has(sender)) flush();
    if (body) body += ',';
    const start = body.length;
    body += JSON.stringify([sender.id, ...fields.map(field => state[field])]);
    positions.set(sender, { start, end: body.length });
    if (members.size === 2 || positions.size === members.size) return flush();
    // Flush after this I/O poll. Wall-clock timers can add an entire OS timer tick.
    if (!timer) timer = setImmediate(flush);
  }

  return {
    offer, publish, flush,
    enable(member, version) {
      if (version !== offer.version || receivers.has(member)) return;
      flush();
      receivers.add(member);
    },
    remove(member) { receivers.delete(member); },
  };
}
