(function () {
  'use strict';

  // Relate HLS.js's local MSE timeline to the FFmpeg source clock using the same
  // segment's sequence number, even when a sliding playlist no longer starts at zero.
  function audioPosition(position, status, fragments) {
    const segments = status.segmentSeconds || [];
    for (let i = segments.length - 1; i >= 0; i--) {
      const {seq, start} = segments[i];
      const end = segments[i + 1]?.start ?? status.liveEdgeSeconds;
      if (position < start || position >= end) continue;
      const local = fragments.get(seq);
      return Number.isFinite(local) ? local + position - start : null;
    }
    return null;
  }

  function inRange(ranges, position) {
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= position && position + 0.12 < ranges.end(i)) return true;
    }
    return false;
  }

  window.createBiliCommentary = function ({video, onState, onBlend, getVolume, hlsClass, sameVideoTimeline = () => false}) {
    const audio = document.createElement('audio');
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 9;
    const context = canvas.getContext('2d', {willReadFrequently:true});
    if (context) context.imageSmoothingQuality = 'high';
    let status, hls, controller, anchor, referenceTimer, unreadableGeneration;
    let rewind, nextPlay = 0, throttled = 0;
    let epoch = 0, nextMatch = 0, ageIndex = 0, lastStatus = 0, nextSeek = 0, nextAudioSeek = 0;
    let lastVideoTime, lastAudioTime, videoAdvancedAt = 0, audioAdvancedAt = 0;
    let enabled = false, closed = false, blended = false, state = 'source';
    let frames = [];
    const fragments = new Map();
    audio.preload = 'auto';
    audio.muted = true;

    function display(value) {
      if (state === value) return;
      state = value;
      onState(value);
    }

    function blend(value) {
      audio.muted = !value;
      if (value === blended) return;
      blended = value;
      onBlend(value);
    }

    function invalidate() {
      epoch++;
      controller?.abort();
      controller = null;
      anchor = null;
      rewind = null;
      frames = [];
      lastVideoTime = lastAudioTime = undefined;
      nextMatch = ageIndex = 0;
      nextAudioSeek = nextPlay = 0;
      throttled = 0;
      blend(false);
      audio.playbackRate = 1;
      display(status ? 'aligning' : 'source');
    }

    function stop() {
      status = null;
      nextSeek = 0;
      invalidate();
      clearInterval(referenceTimer);
      referenceTimer = null;
      const previous = hls;
      hls = null;
      previous?.destroy();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      fragments.clear();
    }

    function sample() {
      if (!context || video.readyState < 2 || video.seeking || video.paused || !video.videoWidth) return;
      const time = video.currentTime;
      if (!Number.isFinite(time)) return;
      if (frames.length && time < frames.at(-1).time - 0.1) invalidate();
      if (frames.length && time - frames.at(-1).time < 0.35) return;
      context.drawImage(video,0,0,16,9);
      const data = context.getImageData(0,0,16,9).data;
      let gray = '';
      for (let i = 0; i < data.length; i += 4) {
        gray += String.fromCharCode((77*data[i] + 150*data[i+1] + 29*data[i+2] + 128) >> 8);
      }
      frames.push({time, gray:btoa(gray)});
      if (frames.length > 180) frames.shift();
      return true;
    }

    async function match(now) {
      if (controller || frames.length < 12 || now < nextMatch || status.state !== 'live') return;
      const ages = [0, 16, 36, 64, 100].filter(age => frames.length >= age + 12 &&
        (!age || sameVideoTimeline(frames[frames.length - age - 1].time, video.currentTime)));
      const end = frames.length - (anchor ? 0 : ages[ageIndex++ % ages.length]);
      const historical = end < frames.length;
      const samples = frames.slice(Math.max(0,end-24),end);
      if (samples.at(-1).time - samples[0].time < 6) return;
      const sentAt = video.currentTime;
      const task = new AbortController();
      const timer = setTimeout(() => task.abort(), 5000);
      task.signal.addEventListener('abort', () => clearTimeout(timer), {once:true});
      const requestEpoch = epoch;
      const generation = status.generation;
      controller = task;
      nextMatch = now + (anchor ? 8000 : 2200);
      try {
        const response = await fetch('/api/commentary/match', {
          method:'POST', credentials:'same-origin', cache:'no-store', signal:task.signal,
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({epoch:requestEpoch, generation, frames:samples})
        });
        if (task.signal.aborted || epoch !== requestEpoch || closed) return;
        if (response.status === 429) {
          const delay = 2000 * 2 ** Math.min(throttled++, 2);
          nextMatch = performance.now() + delay * (1 + Math.random());
          return;
        }
        if (!response.ok) return;
        throttled = 0;
        const result = await response.json();
        if (closed || task.signal.aborted || epoch !== requestEpoch || result.epoch !== requestEpoch ||
            video.seeking || video.paused || Math.abs(video.currentTime - sentAt) > 5 ||
            (historical && !sameVideoTimeline(samples.at(-1).time, video.currentTime)) ||
            result.generation !== generation || status?.generation !== generation) return;
        const short = samples.length < 20;
        const reliable = Number.isFinite(result.score) && result.score >= (short ? 0.80 : 0.73) &&
          Number.isFinite(result.margin) && result.margin >= (short ? 0.12 : 0.075);
        if (result.ok && reliable && Number.isFinite(result.offsetSeconds)) {
          anchor = {offset:result.offsetSeconds, verified:performance.now()};
          ageIndex = 0;
        } else if (anchor && result.reason !== 'insufficient-frames' && result.reason !== 'ambiguous-match') {
          anchor = null;
          nextMatch = performance.now() + 1200;
          blend(false);
          display('aligning');
        }
      } catch { /* A missed verification does not renew the previous alignment. */ }
      finally {
        clearTimeout(timer);
        if (controller === task) controller = null;
      }
    }

    function follow(now) {
      if (!enabled || !anchor || now - anchor.verified > 26000 ||
          video.paused || video.seeking || video.readyState < 3) return false;
      if (lastVideoTime !== video.currentTime) videoAdvancedAt = now;
      if (lastAudioTime !== audio.currentTime) audioAdvancedAt = now;
      lastVideoTime = video.currentTime;
      lastAudioTime = audio.currentTime;
      if (now - videoAdvancedAt > 1250) return false;
      const target = video.currentTime + anchor.offset;
      if (target >= status.liveEdgeSeconds && now >= nextSeek) {
        const delayed = status.liveEdgeSeconds - 4 - anchor.offset;
        if (delayed >= 0 && inRange(video.buffered, delayed)) {
          nextSeek = now + 18000;
          const from = video.currentTime, mapping = anchor;
          invalidate();
          if (sameVideoTimeline(from, delayed)) rewind = {from, to:delayed, mapping, deadline:now+3000};
          video.currentTime = delayed;
        }
        return false;
      }
      const local = audioPosition(target, status, fragments);
      if (local === null) return false;
      const drift = local - audio.currentTime;
      if (!inRange(audio.buffered, local) || Math.abs(drift) > 0.32) {
        if (!audio.seeking && now >= nextAudioSeek && inRange(audio.seekable, local)) {
          nextAudioSeek = now + 1200;
          audio.currentTime = local;
        }
        return false;
      }
      if (audio.paused || audio.seeking || audio.readyState < 3 || now - audioAdvancedAt > 1250) return false;
      audio.playbackRate = Math.min(1.07, Math.max(0.93, video.playbackRate + drift * 0.16));
      setVolume();
      return true;
    }

    function setVolume() {
      audio.volume = Math.max(0, Math.min(1, Number(getVolume()) || 0));
    }

    function tick() {
      if (!status || closed) return;
      const now = performance.now();
      if (now - lastStatus > 20000) return stop();
      if (anchor && now - anchor.verified > 26000) anchor = null;
      if (rewind) {
        if (now < rewind.deadline) return;
        invalidate();
      }
      let sampled;
      try { sampled = sample(); } catch (error) {
        if (error.name === 'SecurityError') {
          unreadableGeneration = status.generation;
          stop();
        } else invalidate();
        return;
      }
      if (sampled) void match(now);
      if (enabled && hls && audio.paused && !video.paused && now >= nextPlay) {
        nextPlay = now + 2000;
        audio.play().catch(() => {});
      }
      const ready = follow(now);
      blend(ready);
      display(ready ? 'synced' : 'aligning');
    }

    function activate() {
      enabled = true;
      if (hls) audio.play().catch(() => {});
    }

    function update(input) {
      if (closed) return;
      const starting = input?.state === 'starting';
      if ((!starting && (input?.state !== 'live' || !input.audioUrl)) ||
          !input.generation || input.generation === unreadableGeneration ||
          !hlsClass?.isSupported() || !context) {
        if (status) stop();
        return;
      }
      lastStatus = performance.now();
      const same = input.generation === status?.generation;
      if (same && input.state === status.state && input.audioUrl === status.audioUrl) {
        status = input;
        return;
      }
      // The picture may be ready several seconds before FFmpeg has published enough audio.
      if (!same || status.state !== 'starting') stop();
      status = input;
      display('aligning');
      referenceTimer ??= setInterval(tick, 500);
      if (starting) return;
      const instance = new hlsClass({liveDurationInfinity:true, maxBufferLength:90, backBufferLength:90});
      hls = instance;
      function remember(frag) {
        if (instance !== hls || !Number.isInteger(frag?.sn) || !Number.isFinite(frag.start)) return;
        fragments.set(frag.sn, frag.start);
        if (fragments.size > 256) fragments.delete(fragments.keys().next().value);
      }
      instance.on(hlsClass.Events.LEVEL_UPDATED, (_,data) => data.details.fragments.forEach(remember));
      instance.on(hlsClass.Events.FRAG_BUFFERED, (_,data) => remember(data.frag));
      instance.on(hlsClass.Events.MANIFEST_PARSED, () => {
        if (instance === hls && enabled) audio.play().catch(() => {});
      });
      instance.on(hlsClass.Events.ERROR, (_,data) => { if (instance === hls && data.fatal) stop(); });
      instance.attachMedia(audio);
      instance.loadSource(input.audioUrl);
    }

    function interrupted() {
      blend(false);
      display(status ? 'aligning' : 'source');
    }
    function onSeeking() {
      if (!rewind || rewind.started || Math.abs(video.currentTime - rewind.to) > 0.25) return invalidate();
      rewind.started = true;
      interrupted();
    }
    function onSeeked() {
      if (!rewind) return;
      const {started, to, from, mapping, deadline} = rewind;
      rewind = null;
      if (!started || performance.now() >= deadline || Math.abs(video.currentTime - to) > 0.25 ||
          !sameVideoTimeline(from, to)) return invalidate();
      anchor = mapping;
    }
    video.addEventListener('seeking', onSeeking);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('emptied', invalidate);
    video.addEventListener('waiting', interrupted);
    video.addEventListener('pause', interrupted);
    audio.addEventListener('waiting', interrupted);
    audio.addEventListener('pause', interrupted);
    audio.addEventListener('stalled', interrupted);
    return {update, activate, setVolume, close() {
      if (closed) return;
      closed = true;
      stop();
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('emptied', invalidate);
      video.removeEventListener('waiting', interrupted);
      video.removeEventListener('pause', interrupted);
      audio.removeEventListener('waiting', interrupted);
      audio.removeEventListener('pause', interrupted);
      audio.removeEventListener('stalled', interrupted);
    }};
  };
})();
