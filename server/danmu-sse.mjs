// One upstream and heartbeat per platform. Keep an upstream warm across short reconnects.
export function createDanmuHub({ getCapacity = () => 50, connect, stop }) {
  const clients = new Map();
  let ping, idle;
  function write(chunk) {
    for (const res of clients.keys()) {
      if (!res.destroyed && !res.writableEnded && res.writableLength < 65536) res.write(chunk);
    }
  }
  function drop(res) {
    const entry = clients.get(res);
    if (!entry) return;
    clients.delete(res);
    clearTimeout(entry.expiry);
    if (!res.destroyed && !res.writableEnded) res.end();
    if (!clients.size) {
      clearInterval(ping);
      idle = setTimeout(stop, 15000);
      idle.unref();
    }
  }
  function route(req, res, { group = null, until = null } = {}) {
    // One current and one reconnecting stream per seat, retaining the old small-room headroom.
    if (clients.size >= Math.max(48, 2 * getCapacity())) {
      res.writeHead(503, { 'Retry-After': '5' });
      return res.end();
    }
    clearTimeout(idle);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const expiry = Number.isFinite(until)
      ? setTimeout(() => drop(res), Math.max(0, until - Date.now())) : null;
    expiry?.unref();
    clients.set(res, { group, expiry });
    res.once('close', () => drop(res));
    if (clients.size === 1) {
      ping = setInterval(() => write(': ping\n\n'), 15000);
      ping.unref();
    }
    void connect();
  }
  return {
    route,
    get active() { return clients.size > 0; },
    publish(content) { write('data: ' + JSON.stringify({ content }) + '\n\n'); },
    revokeGroup(group) {
      if (group) for (const [res, entry] of clients) if (entry.group === group) drop(res);
    },
    close() {
      for (const res of clients.keys()) drop(res);
      clearTimeout(idle);
      stop();
    },
  };
}
