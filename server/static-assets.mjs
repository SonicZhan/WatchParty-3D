import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const compressible = new Set(['.html','.css','.js','.mjs','.json','.md','.txt','.wasm','.bin']);
const br = promisify(brotliCompress);
const gz = promisify(gzip);

async function compress(file, encoding) {
  const raw = await readFile(file);
  return encoding === 'br'
    ? br(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
    : gz(raw, { level: 6 });
}

function selectEncoding(header, canCompress) {
  if (!header) return 'identity';
  const weights = new Map();
  for (const part of header.toLowerCase().split(',')) {
    const match = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(part);
    if (match) weights.set(match[1], Number(match[2] ?? 1));
  }
  const wildcard = weights.get('*');
  const brotli = canCompress ? weights.get('br') ?? wildcard ?? 0 : 0;
  const gzip = canCompress ? weights.get('gzip') ?? wildcard ?? 0 : 0;
  const identity = weights.get('identity');
  if (Math.max(brotli, gzip) > 0 && Math.max(brotli, gzip) >= (identity ?? 0)) {
    return brotli >= gzip ? 'br' : 'gzip';
  }
  return (identity ?? (wildcard === 0 ? 0 : 1)) > 0 ? 'identity' : null;
}

function matches(header, tag) {
  if (!header) return false;
  const strong = tag.slice(2);
  return header.split(',').some(part => {
    const value = part.trim();
    return value === '*' || value === tag || value === strong;
  });
}

// Called only after the room's file allowlist check. Setup and API responses never enter this cache.
export function createStaticResponder(encode = compress, limit = 128) {
  const cache = new Map();
  function compressed(file, encoding, tag) {
    const key = encoding + ':' + file;
    const cached = cache.get(key);
    if (cached?.tag === tag) return cached.pending;
    // Publish the promise before any I/O finishes. A stale failure must not evict a newer version.
    const pending = encode(file, encoding).catch(error => {
      if (cache.get(key)?.pending === pending) cache.delete(key);
      throw error;
    });
    cache.delete(key);
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    cache.set(key, { tag, pending });
    return pending;
  }

  return async function serve(req, res, file, contentType, extraHeaders) {
    const info = await stat(file);
    if (res.destroyed) return;
    const canCompress = info.size >= 1024 && compressible.has(extname(file));
    const encoding = selectEncoding(req.headers['accept-encoding'], canCompress);
    if (!encoding) {
      res.writeHead(406, { 'Vary': 'Accept-Encoding', 'Cache-Control': 'no-store' });
      return res.end();
    }
    // Weak validator per representation. Include file identity for same-size atomic replacements.
    const tag = 'W/"' + [info.ino, info.size, info.mtimeMs, info.ctimeMs, encoding].join('-') + '"';
    const headers = { 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding', ETag: tag, ...extraHeaders };
    if (matches(req.headers['if-none-match'], tag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    headers['Content-Type'] = contentType;
    if (encoding !== 'identity') {
      const data = await compressed(file, encoding, tag);
      if (res.destroyed) return;
      res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': data.length });
      return req.method === 'HEAD' ? res.end() : res.end(data);
    }
    res.writeHead(200, { ...headers, 'Content-Length': info.size });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file);
    res.once('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  };
}
