import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createStaticResponder } from './static-assets.mjs';

async function fixture(t, encode, limit) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cinema-static-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'asset.js');
  await writeFile(file, 'a'.repeat(2048));
  const serve = createStaticResponder(encode, limit);
  async function request(accept, tag, onNegotiation) {
    const req = { method: 'HEAD', headers: {
      get 'accept-encoding'() { onNegotiation?.(); return accept; },
      'if-none-match': tag,
    } };
    const res = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end() {},
    };
    await serve(req, res, file, 'text/javascript');
    return res;
  }
  return { file, request };
}

test('compression is shared per variant, including cold bursts, and the cache is bounded', { timeout: 5000 }, async t => {
  const calls = [];
  const ready = Promise.withResolvers();
  let arrivals = 0;
  // Keep compression pending until all ten asynchronous stat calls have completed.
  const arrived = () => { if (++arrivals === 10) ready.resolve(); };
  const { request } = await fixture(t, async (file, encoding) => {
    calls.push(encoding);
    await ready.promise;
    return Buffer.alloc(16);
  }, 1);
  const burst = await Promise.all(Array.from({ length: 10 }, () => request('br, gzip', undefined, arrived)));
  assert.ok(burst.every(r => r.headers.ETag === burst[0].headers.ETag));
  assert.deepEqual(calls, ['br']);
  const gzip = await request('br;q=0.3, gzip;q=0.8');
  assert.equal(gzip.headers['Content-Encoding'], 'gzip');
  assert.notEqual(gzip.headers.ETag, burst[0].headers.ETag);
  assert.equal((await request('br', burst[0].headers.ETag)).status, 304);
  assert.deepEqual(calls, ['br','gzip'], '304 works without a cached payload');
  await request('br');
  assert.deepEqual(calls, ['br','gzip','br']);
  assert.equal((await request('br;q=0,gzip;q=0')).headers['Content-Encoding'], undefined);
  assert.equal((await request('gzip;q=0.5,identity;q=1')).headers['Content-Encoding'], undefined);
  assert.equal((await request('*;q=0')).status, 406);
  assert.equal((await request('br;q=0,*;q=1')).headers['Content-Encoding'], 'gzip');
});

test('failed compression is retryable and a stale failure cannot evict a replacement', async t => {
  let calls = 0;
  const started = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const { file, request } = await fixture(t, async () => {
    calls++;
    if (calls === 1) throw Error('retry');
    if (calls === 2) {
      started.resolve();
      return blocked.promise;
    }
    return Buffer.alloc(24);
  });
  await assert.rejects(request('br'), /retry/);
  const old = request('br');
  await started.promise;
  await writeFile(file + '.new', 'b'.repeat(2048));
  await rename(file + '.new', file);
  const updated = await request('br');
  assert.equal(updated.headers['Content-Length'], 24);
  blocked.reject(Error('stale'));
  await assert.rejects(old, /stale/);
  await request('br');
  assert.equal(calls, 3);
  await writeFile(file, 'c'.repeat(4096));
  const changed = await request('br', updated.headers.ETag);
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.ETag, updated.headers.ETag);
  assert.equal(calls, 4);
});
