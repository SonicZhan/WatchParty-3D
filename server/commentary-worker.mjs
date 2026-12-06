import http from 'node:http';
import {createDouyuCommentary} from './douyu-commentary.mjs';

// Keep live decoding out of the room process and its memory limit.
const service = createDouyuCommentary();
const server = http.createServer(async (req, res) => {
  try {
    if (await service.handle(req, res)) return;
    res.writeHead(404).end();
  } catch {
    if (!res.headersSent) res.writeHead(503);
    res.end();
  }
});
server.requestTimeout = 15000;
server.listen(Number(process.env.COMMENTARY_PORT || 41733), '127.0.0.1');
function close() { service.close(); server.close(); server.closeAllConnections(); }
process.once('SIGTERM', close);
process.once('SIGINT', close);
