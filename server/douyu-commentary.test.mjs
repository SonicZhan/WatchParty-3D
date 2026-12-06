import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  commentaryFfmpegArgs, createDouyuCommentary, getDouyuRoomStatus, parseCommentarySegments
} from './douyu-commentary.mjs';

const offline = () => new Response(JSON.stringify({
  room: { room_id: 6979222, nickname: '玩机器丶Machine', show_status: 2, videoLoop: 0, room_name: '玩机器' }
}));

test('reads anonymous Douyu metadata and rejects an unrelated room', async () => {
  assert.deepEqual(await getDouyuRoomStatus(offline), { online: false, replay: false, title: '玩机器' });
  const replay = () => new Response(JSON.stringify({
    room: { room_id: 6979222, nickname: '玩机器丶Machine', show_status: 1, videoLoop: 1 }
  }));
  assert.deepEqual(await getDouyuRoomStatus(replay), { online: false, replay: true, title: '' });
  const unrelated = () => new Response(JSON.stringify({
    room: { room_id: 6657, nickname: '玩机器丶Machine', show_status: 1, videoLoop: 0 }
  }));
  await assert.rejects(getDouyuRoomStatus(unrelated), /invalid room status/);
});

test('reports an offline room and bounds match requests', async () => {
  let polls = 0;
  const commentary = createDouyuCommentary({
    fetchPage: () => { polls++; return offline(); }, viewerTimeoutMs: 20
  });
  const request = async (resource, body, headers = {}) => {
    const data = Buffer.from(JSON.stringify(body ?? null));
    const req = Object.assign(Readable.from([data]), {
      url: `/api/commentary/${resource}`, method: body === undefined ? 'GET' : 'POST', headers
    });
    const result = {};
    const handled = await commentary.handle(req, {
      writeHead(code) { result.status = code; },
      end(text) { result.body = JSON.parse(text); }
    });
    assert.equal(handled, true);
    return result;
  };
  try {
    assert.equal(polls, 0);
    const coldMatch = await request('match', { epoch: 'cold', frames: [] });
    assert.equal(coldMatch.body.reason, 'generation-unavailable');
    assert.equal(polls, 0);
    const coldStatus = await request('status');
    assert.equal(coldStatus.body.state, 'checking');
    await new Promise(resolve => setImmediate(resolve));
    const { body: status } = await request('status');
    assert.equal(status.state, 'offline');
    assert.equal(status.audioUrl, null);
    assert.equal((await request('match', { epoch: 1, frames: Array(33).fill({}) })).status, 400);
    assert.equal((await request('match', 'x'.repeat(13_000))).status, 413);
    assert.equal((await request('match', {}, { 'content-length': '13000' })).status, 413);
    const { body: response } = await request('match', { epoch: 'current', frames: [] });
    assert.equal(response.epoch, 'current');
    assert.equal(response.reason, 'generation-unavailable');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(polls, 1);
    assert.equal((await request('status')).body.state, 'checking');
    assert.equal(polls, 2);
  } finally {
    commentary.close();
  }
});

test('segment index retains FFmpeg audio PTS and the segments contain audio only', t => {
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
  if (spawnSync(ffmpeg, ['-version']).error?.code === 'ENOENT' ||
      spawnSync(ffprobe, ['-version']).error?.code === 'ENOENT') {
    t.skip('FFmpeg and FFprobe are required for the media fixture');
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'guansai-commentary-test-'));
  const generation = 'aaaa';
  try {
    const video = 'testsrc=size=160x90:rate=24:d=8';
    const audio = 'sine=frequency=780:sample_rate=48000:d=8';
    const production = commentaryFfmpegArgs('unused', generation);
    const args = [...production.slice(0, production.indexOf('-tls_verify')),
      '-f', 'lavfi', '-i', video, '-itsoffset', '0.7', '-f', 'lavfi', '-i', audio,
      ...production.slice(production.indexOf('-i') + 2)];
    args[args.indexOf('0:a:0')] = '1:a:0';
    const encoded = spawnSync(ffmpeg, args, { cwd: directory });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
    assert.equal(encoded.stdout.byteLength, 16 * 9 * 32);
    assert.match(encoded.stderr.toString(), /pts_time:0\.25\s/);
    const csv = readFileSync(join(directory, 'segments.csv'), 'utf8');
    const segments = parseCommentarySegments(csv, generation);
    const segment = segments[1];
    assert.ok(segment.start > 2 && segment.start < 2.8);
    const probe = file => {
      const result = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'packet=pts_time:stream=codec_type,codec_name',
        '-read_intervals', '%+#1', '-of', 'json', join(directory, file)], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const parsed = probe(segment.file);
    assert.deepEqual(parsed.streams[0], { codec_name: 'aac', codec_type: 'audio' });
    assert.equal(parsed.streams.length, 1);
    assert.ok(Math.abs(Number(parsed.packets[0].pts_time) - segment.start) < 0.001);
    const firstPts = Number(probe(segments[0].file).packets[0].pts_time);
    assert.ok(firstPts > 0.6 && firstPts < 0.71);
    assert.equal(segments[0].start, 0);
    assert.equal(parseCommentarySegments(csv, generation, firstPts)[0].start, firstPts);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
