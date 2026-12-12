import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {matchCommentaryFrames} from './commentary-align.mjs';

function makeFrames(count, pattern = n => n) {
  return Array.from({length:count}, (_, n) => ({
    time:n * 0.5,
    gray:Uint8Array.from({length:144}, (_, i) =>
      Math.round(120 + 45 * Math.sin(i * 0.4 + pattern(n) * 0.7) +
                       38 * Math.cos(i * 0.15 - pattern(n) ** 2 * 0.11)))
  }));
}

test('matches different media clocks, contrast and small sampler jitter', () => {
  const commentary = makeFrames(125);
  const official = commentary.slice(25,52).map(({time,gray}, i) => ({
    time:time + 120 + Math.sin(i) * 0.025,
    gray:Array.from(gray, p => Math.round(10 + p * 0.82))
  }));
  const match = matchCommentaryFrames(official, commentary);
  assert.equal(match.ok, true);
  assert.ok(Math.abs(match.offsetSeconds + 120) < 0.03);
  assert.equal(match.commentaryTime, match.officialTime + match.offsetSeconds);
});

test('rejects frozen shots, unrelated visuals and two equally valid clips', () => {
  const frozen = makeFrames(40, () => 3);
  assert.equal(matchCommentaryFrames(frozen, frozen).ok, false);
  const clockOnly = frozen.map(({time,gray}, i) => {
    const pixels = gray.slice();
    pixels[73] = (i * 53) % 256;
    return {time, gray:pixels};
  });
  assert.equal(matchCommentaryFrames(clockOnly, clockOnly).ok, false);
  const unrelated = makeFrames(50, n => n * 1.618 + 1);
  assert.equal(matchCommentaryFrames(unrelated, makeFrames(70)).ok, false);
  const repeated = makeFrames(90, n => n % 30);
  assert.equal(matchCommentaryFrames(repeated.slice(3,25), repeated).reason, 'ambiguous-match');
});

test('quarter-second reference frames resolve a moving scene sampled between the older half-second marks', () => {
  const reference = makeFrames(180).map((f,i) => ({...f, time:i/4}));
  const viewer = reference.slice(41,89).filter((_,i) => i%2 === 0)
    .map(f => ({...f, time:f.time + 70}));
  assert.equal(matchCommentaryFrames(viewer,reference.filter((_,i) => i%2 === 0)).ok,false);
  const result = matchCommentaryFrames(viewer,reference);
  assert.equal(result.ok,true);
  assert.equal(result.offsetSeconds,-70);
});

test('rejects an unordered or truncated sample set', () => {
  const frames = makeFrames(30);
  assert.equal(matchCommentaryFrames(frames.slice(0,8), frames).reason, 'insufficient-frames');
  assert.equal(matchCommentaryFrames([...frames].reverse(), frames).reason, 'invalid-frames');
  assert.equal(matchCommentaryFrames([{time:0, gray:[]}], frames).reason, 'invalid-frames');
});

test('a complete 184-second reference window remains matchable at four frames per second', () => {
  let seed = 113;
  const reference = Array.from({length:736}, (_,i) => ({time:i/4, gray:Uint8Array.from({length:144}, () => {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0;
    return seed >>> 24;
  })}));
  const viewer = reference.slice(680,734).filter((_,i) => i % 2 === 0).map(f => ({...f,time:f.time - 150}));
  const match = matchCommentaryFrames(viewer, reference);
  assert.equal(match.ok, true);
  assert.equal(match.offsetSeconds, 150);
});

test('matches two independent FFmpeg decodes with a crop in time and a station logo', t => {
  const source = 'life=size=80x45:rate=4:seed=134:mold=12,trim=duration=36,scale=320:180:flags=neighbor';
  function decode(filter) {
    return spawnSync('ffmpeg', ['-v','error','-f','lavfi','-i',source,'-vf',filter,
      '-f','rawvideo','-pix_fmt','gray','pipe:1'], {windowsHide:true});
  }
  const reference = decode('fps=2,scale=16:9:flags=area');
  if (reference.error?.code === 'ENOENT') return t.skip('ffmpeg unavailable');
  const clipped = decode('trim=start=8:end=21,setpts=PTS-STARTPTS,drawbox=x=0:y=0:w=35:h=18:color=white:t=fill,fps=2,scale=16:9:flags=area');
  function samples(result) {
    assert.equal(result.status, 0, result.stderr?.toString());
    return Array.from({length:result.stdout.length / 144}, (_, i) => ({
      time:i/2, gray:result.stdout.subarray(i * 144, (i+1) * 144)
    }));
  }
  const match = matchCommentaryFrames(samples(clipped), samples(reference));
  assert.equal(match.ok, true, JSON.stringify(match));
  assert.equal(match.offsetSeconds, 8);
});
