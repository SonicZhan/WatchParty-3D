// Both samplers downscale the full picture to 16 x 9 luma pixels in row-major order.
// Compare the central 12 x 7 to reduce the influence of logos and score overlays.
const features = 84;
const stepTolerance = 0.36;

function prepare(frames, limit) {
  if (!Array.isArray(frames) || frames.length > limit) return null;
  const result = [];
  for (const frame of frames) {
    if (!Number.isFinite(frame?.time) || frame.gray?.length !== 144 ||
        (result.length && frame.time <= result.at(-1).time)) return null;
    const pixels = new Float64Array(features);
    let i = 0, sum = 0;
    for (let y = 1; y < 8; y++) {
      for (let x = 2; x < 14; x++) {
        const value = frame.gray[y * 16 + x];
        if (!Number.isFinite(value) || value < 0 || value > 255) return null;
        pixels[i++] = value;
        sum += value;
      }
    }
    let energy = 0;
    for (let k = 0; k < features; k++) {
      pixels[k] -= sum / features;
      energy += pixels[k] ** 2;
    }
    result.push({time: frame.time, pixels, energy});
  }
  return result;
}

function nearest(frames, time) {
  let low = 0, high = frames.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid].time < time) low = mid + 1;
    else high = mid;
  }
  if (low && time - frames[low - 1].time < frames[low].time - time) return low - 1;
  return low;
}

function spatial(a, b) {
  let dot = 0;
  for (let i = 0; i < features; i++) dot += a.pixels[i] * b.pixels[i];
  return dot / Math.sqrt(a.energy * b.energy);
}

function motion(a, b, prevA, prevB) {
  let dot = 0, aa = 0, bb = 0, changed = 0;
  for (let i = 0; i < features; i++) {
    const da = a.pixels[i] - prevA.pixels[i], db = b.pixels[i] - prevB.pixels[i];
    dot += da * db;
    aa += da * da;
    bb += db * db;
    if (Math.abs(da) > 7 && Math.abs(db) > 7) changed++;
  }
  // A moving overlay on an otherwise frozen scene should not establish an anchor.
  if (changed < 8 || aa < features * 25 || bb < features * 25) return null;
  return dot / Math.sqrt(aa * bb);
}

function median(values) {
  values.sort((a,b) => a - b);
  const middle = values.length >>> 1;
  return values.length % 2 ? values[middle] : (values[middle-1] + values[middle]) / 2;
}

function evaluate(a, b, offset) {
  const offsets = [];
  let spatialSum = 0, motionSum = 0, moves = 0, prevA, prevB, prevIndex = -1;
  let firstMotion = null, lastMotion = null;
  for (const frame of a) {
    const index = nearest(b, frame.time + offset), target = b[index];
    if (index <= prevIndex || Math.abs(target.time - frame.time - offset) > stepTolerance ||
        Math.min(target.energy, frame.energy) < features * 25) continue;
    offsets.push(target.time - frame.time);
    spatialSum += spatial(frame, target);
    if (prevA && frame.time - prevA.time <= 1.25) {
      const similarity = motion(frame, target, prevA, prevB);
      if (similarity !== null) {
        moves++;
        motionSum += similarity;
        firstMotion ??= frame.time;
        lastMotion = frame.time;
      }
    }
    prevA = frame;
    prevB = target;
    prevIndex = index;
  }
  if (offsets.length < Math.max(12, a.length * 0.82) || moves < 5 || lastMotion-firstMotion < 3) return null;
  const picture = spatialSum / offsets.length, movement = motionSum / moves;
  return {offsetSeconds:median(offsets), score:0.60 * picture + 0.40 * movement,
    picture, movement, matches:offsets.length};
}

export function matchCommentaryFrames(officialFrames, commentaryFrames) {
  // 92 two-second HLS segments at four samples per second, plus boundary jitter.
  const a = prepare(officialFrames, 96), b = prepare(commentaryFrames, 768);
  if (!a || !b) return {ok:false, reason:'invalid-frames'};
  if (a.length < 12 || b.length < 12 || a.at(-1).time - a[0].time < 6) return {ok:false, reason:'insufficient-frames'};
  const anchor = a[a.length >>> 1].time;
  const candidates = [];
  for (const target of b) {
    const candidate = evaluate(a, b, target.time - anchor);
    if (candidate) candidates.push(candidate);
  }
  candidates.sort((x,y) => y.score - x.score);
  const best = candidates[0];
  if (!best || best.picture < 0.76 || best.movement < 0.50 || best.score < 0.73) return {ok:false, reason:'no-reliable-match'};
  const rival = candidates.find(c => Math.abs(c.offsetSeconds - best.offsetSeconds) > 0.8);
  const margin = best.score - (rival?.score ?? 0);
  if (margin < 0.075) return {ok:false, reason:'ambiguous-match'};
  return {ok:true, offsetSeconds:best.offsetSeconds, officialTime:anchor,
    commentaryTime:anchor + best.offsetSeconds, score:best.score, margin, matches:best.matches};
}
