import { spawn, execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { matchCommentaryFrames } from './commentary-align.mjs';

const ROOM = 'https://www.douyu.com/6657';
const ROOM_ID = '6979222';
const REAL_ROOM = `https://www.douyu.com/${ROOM_ID}`;
const STATUS_URL = `https://www.douyu.com/betard/${ROOM_ID}`;
const ROOT = '/api/commentary/';
const WINDOW = 92;
export const commentaryFrameRate = 4;
const FRAME_BYTES = 16 * 9;
const BODY_LIMIT = 12 * 1024;
const MATCH_BURST = 50;
const MATCHES_PER_SECOND = 8;
const run = promisify(execFile);

export async function getDouyuRoomStatus(fetchPage = fetch, signal) {
  const timeout = AbortSignal.timeout(5000);
  const response = await fetchPage(STATUS_URL, {
    redirect: 'error', headers: { accept: 'application/json', referer: ROOM },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (!response.ok) throw new Error('room status unavailable');
  const { room } = await response.json();
  if (String(room?.room_id) !== ROOM_ID || room.nickname !== '玩机器丶Machine' ||
      !['0', '1', '2'].includes(String(room.show_status))) {
    throw new Error('invalid room status');
  }
  const showing = String(room.show_status) === '1';
  const replay = String(room.videoLoop) === '1';
  if (showing && !['0', '1'].includes(String(room.videoLoop))) throw new Error('unknown replay status');
  return { online: showing && !replay, replay, title: String(room.room_name ?? '').slice(0, 180) };
}

function httpsSource(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid media source');
  return url.href;
}

async function resolveMedia(streamlink, signal) {
  const { stdout } = await run(streamlink, [
    '--no-config', '--no-plugin-cache', '--no-plugin-sideloading', '--stream-url', REAL_ROOM, 'worst'
  ], {
    timeout: 14_000, maxBuffer: 32 * 1024, signal, windowsHide: true
  });
  return httpsSource(stdout.trim());
}

export function commentaryFfmpegArgs(input, generation) {
  return ['-nostdin', '-hide_banner', '-loglevel', 'info', '-nostats',
    '-tls_verify', '1', '-rw_timeout', '12000000', '-referer', 'https://www.douyu.com/',
    '-protocol_whitelist', 'https,tls,tcp,crypto', '-i', input,
    '-map', '0:a:0', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '96k',
    '-f', 'segment', '-segment_format', 'mpegts', '-segment_format_options', 'mpegts_copyts=1',
    '-segment_time', '2', '-segment_list_size', String(WINDOW), '-segment_list', 'segments.csv',
    '-segment_list_type', 'csv', `segment-${generation}-%d.ts`,
    '-map', '0:v:0', '-vf', `fps=${commentaryFrameRate},scale=16:9:flags=area,format=gray,showinfo`,
    '-c:v', 'rawvideo', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1'];
}

export function parseCommentarySegments(csv, generation, firstAudioStart) {
  const segments = [];
  for (const line of csv.trimEnd().split(/\r?\n/)) {
    const match = /^(segment-([a-f0-9]+)-(\d+)\.ts),(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(line);
    if (!match || match[2] !== generation) continue;
    const seq = Number(match[3]);
    const start = seq === 0 && Number.isFinite(firstAudioStart) ? firstAudioStart : Number(match[4]);
    const end = Number(match[5]);
    const previous = segments.at(-1);
    if (!(end > start) || (previous && (seq !== previous.seq + 1 || start <= previous.start))) return [];
    segments.push({ file: match[1], seq, start, end });
  }
  return segments;
}

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readMatch(req) {
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > BODY_LIMIT) {
      req.resume();
      return undefined;
    }
    parts.push(part);
  }
  const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!body || !Array.isArray(body.frames) || body.frames.length > 32 ||
      !['number', 'string'].includes(typeof body.epoch) || String(body.epoch).length > 128) {
    throw new Error('invalid frames');
  }
  const frames = body.frames.map(frame => {
    if (!Number.isFinite(frame?.time) || frame.time < 0 || typeof frame.gray !== 'string' ||
        !/^[A-Za-z0-9+/]{192}$/.test(frame.gray)) throw new Error('invalid frame');
    return { time: frame.time, gray: Buffer.from(frame.gray, 'base64') };
  });
  return { epoch: body.epoch, generation: body.generation, frames };
}

export function createDouyuCommentary({
  fetchPage = fetch, ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe = process.env.FFPROBE_PATH || 'ffprobe',
  streamlink = process.env.STREAMLINK_PATH || 'streamlink',
  mediaUrl = process.env.DOUYU_COMMENTARY_MEDIA_URL,
  enabled = process.env.DOUYU_COMMENTARY_ENABLED !== '0',
  intervalMs = 10_000, viewerTimeoutMs = 60_000
} = {}) {
  let state = 'checking';
  let room = { online: null, replay: false, title: '' };
  let active;
  let controller;
  let timer;
  let idleTimer;
  let closed = false;
  let tokens = MATCH_BURST, refilled = performance.now();

  function finish(session) {
    if (active === session) {
      active = undefined;
      if (!closed && timer && room.online !== false) state = 'unavailable';
    }
    void rm(session.directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  function refreshSegments(session) {
    // FFmpeg completes a segment every two seconds. One read serves the entire burst of viewers.
    if (session.reading) return session.reading;
    if (performance.now() < session.readAfter) return;
    session.reading = readIndex(session).finally(() => {
      session.readAfter = performance.now() + 250;
      session.reading = null;
    });
    return session.reading;
  }

  async function readIndex(session) {
    let csv;
    try {
      csv = await readFile(join(session.directory, 'segments.csv'), 'utf8');
    } catch { return; }
    if (active !== session || !room.online || csv === session.csv) return;
    const next = parseCommentarySegments(csv, session.generation, session.firstAudioStart);
    if (!next.length) return;
    if (next[0].seq === 0) {
      // FFmpeg starts the first CSV row at zero even when AAC begins later than video.
      if (session.firstAudioStart === undefined) {
        session.firstAudioStart = null;
        void run(ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'packet=pts_time',
          '-read_intervals', '%+#1', '-of', 'csv=p=0', next[0].file], {
          cwd: session.directory, timeout: 3000, windowsHide: true, maxBuffer: 4096
        }).then(({ stdout }) => {
          const value = stdout.trim().split(',')[0];
          const time = Number(value);
          if (!value || !Number.isFinite(time) || time >= next[0].end) throw new Error('invalid audio PTS');
          session.firstAudioStart = time;
        }).catch(() => session.child.kill());
      }
      if (session.firstAudioStart === null) return;
    }
    if (next.at(-1).seq < (session.segments.at(-1)?.seq ?? -1)) return;
    const first = next[0].seq;
    // Keep one previously published segment around for an in-flight request.
    while (session.pruned < first - 1) {
      const old = `segment-${session.generation}-${session.pruned++}.ts`;
      void unlink(join(session.directory, old)).catch(() => {});
    }
    if (session.segments.at(-1)?.seq !== next.at(-1).seq) session.lastProgress = Date.now();
    session.segments = next;
    session.segmentSeconds = next.map(({ seq, start }) => ({ seq, start }));
    session.csv = csv;
  }

  async function start(input, signal) {
    const generation = randomUUID().replaceAll('-', '');
    const directory = await mkdtemp(join(tmpdir(), 'guansai-commentary-'));
    let child;
    try {
      signal.throwIfAborted();
      child = spawn(ffmpeg, commentaryFfmpegArgs(input, generation), {
        cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
      });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    const session = { generation, directory, child, frames: [], segments: [], pruned: 0,
      lastProgress: Date.now(), readAfter: 0 };
    active = session;
    state = 'starting';
    let buffer = Buffer.alloc(0);
    const pixels = [];
    const times = [];
    function commitFrames() {
      while (pixels.length && times.length) {
        const time = times.shift();
        const gray = pixels.shift();
        if (time >= 0 && (session.frames.at(-1)?.time ?? -1) < time) session.frames.push({ time, gray });
        while (session.frames.length > WINDOW * 2 * commentaryFrameRate || time - session.frames[0]?.time > WINDOW * 2) session.frames.shift();
      }
      if (pixels.length > 64 || times.length > 64) child.kill();
    }
    child.stdout.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= FRAME_BYTES) {
        pixels.push(Uint8Array.from(buffer.subarray(0, FRAME_BYTES)));
        buffer = buffer.subarray(FRAME_BYTES);
      }
      commitFrames();
    });
    createInterface({ input: child.stderr }).on('line', line => {
      if (!line.includes('Parsed_showinfo')) return;
      const match = /\bn:\s*\d+.*\bpts_time:(-?[\d.e+]+)/i.exec(line);
      const time = match && Number(match[1]);
      if (match && Number.isFinite(time)) {
        times.push(time);
        commitFrames();
      }
    });
    child.once('error', () => {});
    child.once('close', () => finish(session));
  }

  async function poll() {
    if (closed || controller) return;
    const attempt = new AbortController();
    controller = attempt;
    try {
      let detected;
      try { detected = await getDouyuRoomStatus(fetchPage, attempt.signal); } catch {}
      if (attempt.signal.aborted || closed) return;
      room = detected ?? { ...room, online: null };
      if (room.online === false) {
        state = 'offline';
        active?.child.kill();
      } else if (room.online !== true) {
        state = 'unavailable';
        active?.child.kill();
      } else if (active) {
        const session = active;
        await refreshSegments(session);
        if (session === active && Date.now() - session.lastProgress > 30_000) session.child.kill();
      } else if (enabled) {
        const source = mediaUrl ? httpsSource(mediaUrl) : await resolveMedia(streamlink, attempt.signal);
        if (!closed && !attempt.signal.aborted) await start(source, attempt.signal);
      } else {
        state = 'unavailable';
      }
    } catch {
      if (!attempt.signal.aborted) state = 'unavailable';
    } finally {
      if (controller === attempt) controller = undefined;
    }
  }

  function status() {
    const segments = active?.segments ?? [];
    const live = room.online === true && segments.length >= 3 &&
      Date.now() - active.lastProgress <= 15_000;
    return {
      state: live ? 'live' : state, online: room.online, replay: room.replay, title: room.title,
      generation: active?.generation ?? null, audioUrl: live ? ROOT + 'live.m3u8' : null,
      mediaSequence: live ? segments[0].seq : null, mediaStartSeconds: live ? segments[0].start : null,
      liveEdgeSeconds: live ? segments.at(-1).end : null,
      segmentSeconds: live ? active.segmentSeconds : []
    };
  }

  function stop() {
    clearInterval(timer);
    clearTimeout(idleTimer);
    timer = undefined;
    idleTimer = undefined;
    controller?.abort();
    controller = undefined;
    const session = active;
    active = undefined;
    session?.child.kill();
    state = 'checking';
    room = { online: null, replay: false, title: '' };
  }

  async function handle(req, res) {
    const pathname = req.url?.split('?')[0];
    if (!pathname?.startsWith(ROOT)) return false;
    const resource = pathname.slice(ROOT.length);
    if (!closed && req.method === 'GET' && resource === 'status' && !timer) {
      timer = setInterval(() => void poll(), intervalMs);
      timer.unref();
      void poll();
    }
    if (timer && ((req.method === 'GET' && ['status', 'live.m3u8'].includes(resource)) ||
        (req.method === 'POST' && resource === 'match'))) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stop, viewerTimeoutMs);
      idleTimer.unref();
    }
    // Segments are addressed from the last published playlist and need no index read.
    if (active && room.online === true && req.method === 'GET' && ['status', 'live.m3u8'].includes(resource)) {
      await refreshSegments(active);
    }
    const snapshot = status();
    if (req.method === 'GET' && resource === 'status') {
      json(res, 200, snapshot);
    } else if (req.method === 'POST' && resource === 'match') {
      const now = performance.now();
      // One simultaneous request per seat, retaining the previous sustained worker budget.
      tokens = Math.min(MATCH_BURST, tokens + (now - refilled) * MATCHES_PER_SECOND / 1000);
      refilled = now;
      if (tokens < 1 || Number(req.headers['content-length']) > BODY_LIMIT) {
        req.resume();
        json(res, tokens < 1 ? 429 : 413, { ok: false, reason: 'request-limit' });
        return true;
      }
      tokens--;
      let body;
      try { body = await readMatch(req); } catch {
        json(res, 400, { ok: false, reason: 'invalid-frames' });
        return true;
      }
      if (!body) json(res, 413, { ok: false, reason: 'request-limit' });
      else if (snapshot.state !== 'live' || active?.generation !== snapshot.generation ||
          (body.generation != null && body.generation !== snapshot.generation)) {
        json(res, 200, { ok: false, reason: 'generation-unavailable', epoch: body.epoch, ...status() });
      } else {
        const frames = active.frames.filter(({ time }) => time >= snapshot.mediaStartSeconds &&
          time <= snapshot.liveEdgeSeconds);
        const result = matchCommentaryFrames(body.frames, frames);
        json(res, 200, { ...result, epoch: body.epoch, ...snapshot });
      }
    } else if (req.method === 'GET' && resource === 'live.m3u8' && snapshot.state === 'live') {
      const segments = active.segments;
      const target = Math.ceil(Math.max(...segments.map(segment => segment.end - segment.start)));
      const header = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${target}`,
        `#EXT-X-MEDIA-SEQUENCE:${segments[0].seq}`];
      const playlist = segments.flatMap(segment => [
        `#EXTINF:${(segment.end - segment.start).toFixed(6)},`, segment.file
      ]);
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
      res.end([...header, ...playlist, ''].join('\n'));
    } else if (req.method === 'GET' && snapshot.state === 'live' &&
        new RegExp(`^segment-${snapshot.generation}-(\\d+)\\.ts$`).test(resource)) {
      const seq = Number(resource.slice(resource.lastIndexOf('-') + 1, -3));
      if (seq >= active.segments[0].seq - 1 && seq <= active.segments.at(-1).seq) {
        const stream = createReadStream(join(active.directory, resource));
        stream.once('open', () => {
          res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'private, max-age=30' });
          stream.pipe(res);
        });
        stream.once('error', () => res.headersSent ? res.destroy() : json(res, 404, { ok: false }));
        res.once('close', () => stream.destroy());
      } else json(res, 404, { ok: false });
    } else {
      json(res, 404, { ok: false });
    }
    return true;
  }

  return {
    handle,
    getFrames: () => active?.frames.slice() ?? [],
    close() {
      closed = true;
      stop();
    }
  };
}
