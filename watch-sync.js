(function () {
  'use strict';

  const MIMES = ['video/webm;codecs=vp8,opus'];
  const HEADERS = { 'Content-Type': 'application/json' };
  const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
  const UPLOAD_PART_BYTES = 384 * 1024;
  const UPLOAD_BATCH_BYTES = 576 * 1024;
  const POLL_MS = 450;
  const START_BUFFER_SECONDS = 1.2;
  const MAX_BATCH = 12;
  const COMMON_HEADROOM_SECONDS = 2.2;
  const FEEDBACK_MS = 750;
  const RATE_WINDOW_MS = 5000;

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // The host normally previews its local recording, so N members produce N-1
  // network video downloads. Leave spare capacity for catch-up bursts and voice.
  function captureProfile(members) {
    const viewers = Math.max(1, Math.min(11, Math.ceil(Number(members) || 1) - 1));
    if (viewers === 1) return {width:1920, height:1080, fps:30, videoBps:2300000, audioBps:80000};
    const audioBps = viewers <= 3 ? 64000 : 48000;
    const videoBps = Math.floor((2850000 / viewers - audioBps) / 1000) * 1000;
    const [width, height, fps] = videoBps >= 1100000 ? [1280,720,25]
      : videoBps >= 500000 ? [960,540,20] : [640,360,15];
    return {width,height,fps,videoBps,audioBps};
  }

  window.createWatchSync = function createWatchSync({
    getPeerId = () => null, getMemberCount = () => 2, onStatus = () => {}, targetDelayMs = 4500,
  } = {}) {
    const video = document.createElement('video');
    video.muted = true;
    video.volume = 0.65;
    video.playsInline = true;
    video.preload = 'auto';
    const clockSamples = [];
    let clockOffset = 0;
    let room = null;
    let playback = null;
    let pollTimer = null;
    let timeline = null;
    let publisher = null;
    let selecting = false;
    let resyncRequested = false;
    let error = '';
    let playbackError = '';
    let ready = false;
    let target = 0;
    let driftMs = null;
    const transfer = { id: null, bytes: 0, requests: 0, started: 0, recent: [] };

    function bufferRange(position) {
      let nearest = null;
      const ranges = video.buffered;
      for (let i = 0; i < ranges.length; i++) {
        const start = ranges.start(i);
        const end = ranges.end(i);
        if (start <= position && position < end) return { start, end };
        if (start > position) return { start, end };
        nearest = { start, end };
      }
      return nearest;
    }

    function resetTransfer(id) {
      if (id === transfer.id) return;
      Object.assign(transfer, { id, bytes: 0, requests: 0, started: 0, recent: [] });
    }

    function recordDownload(id, bytes) {
      if (transfer.id !== id) return;
      const now = performance.now();
      transfer.bytes += bytes;
      transfer.recent.push({ now, bytes });
    }

    function emit() {
      const currentFrame = playback && performance.now() - playback.lastFrame < 750;
      const framePosition = currentFrame ? playback.framePosition : null;
      const now = performance.now();
      while (transfer.recent[0]?.now < now - RATE_WINDOW_MS) transfer.recent.shift();
      const recentBytes = transfer.recent.reduce((sum, sample) => sum + sample.bytes, 0);
      const throughput = recentBytes * 8 / Math.max(500, Math.min(RATE_WINDOW_MS, now - transfer.started)) / 1000;
      const range = bufferRange(target);
      const settings = publisher?.stream.getVideoTracks()[0]?.getSettings();
      const encoded = publisher?.encodedSamples || [];
      while (encoded[0]?.now < now - RATE_WINDOW_MS) encoded.shift();
      const encodedSeconds = publisher ? Math.min(RATE_WINDOW_MS, now - publisher.startedAt)/1000 : 0;
      onStatus({
        active: Boolean(timeline?.active), id: timeline?.id || null,
        publishing: Boolean(publisher), selecting, ready, error: error || playbackError, target, driftMs,
        phase: timeline?.playout?.phase,
        position: video.currentTime || 0, muted: video.muted,
        frames: playback?.frames || 0, framePosition, localMirror: Boolean(playback?.mirror),
        bufferAheadMs: range && range.start <= target + 0.22 ? Math.max(0, Math.round((range.end - target) * 1000)) : 0,
        downloadBytes: transfer.bytes, downloadMbps: Math.round(throughput * 100) / 100,
        downloadRequests: transfer.requests,
        captureTarget: publisher?.profile || null,
        captureActual: settings ? {width:settings.width,height:settings.height,fps:settings.frameRate} : null,
        encodedMbps: encodedSeconds >= 1
          ? Math.round(encoded.reduce((total,sample)=>total+sample.bytes,0)*8/encodedSeconds/10000)/100 : null,
        decodedWidth: video.videoWidth, decodedHeight: video.videoHeight,
        chunksBehind: playback && !playback.mirror ? Math.max(0, (timeline?.lastSeq ?? -1) + 1 - playback.nextSeq) : 0,
        synced: ready && framePosition !== null && !video.paused && driftMs !== null
          && Math.abs(driftMs) <= 250 && Math.abs(target - framePosition) <= 0.25,
      });
    }

    function updateClock(serverNow, sendAt, receiveAt) {
      if (!Number.isFinite(serverNow)) return;
      clockSamples.push({ rtt: receiveAt - sendAt, offset: serverNow - (receiveAt + sendAt) / 2 });
      if (clockSamples.length > 8) clockSamples.shift();
      const offsets = clockSamples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, 3)
        .map(s => s.offset).sort((a, b) => a - b);
      clockOffset = offsets[Math.floor(offsets.length / 2)];
    }

    function timelineTime(status) {
      const now = performance.now() + clockOffset;
      const playout = status.playout;
      if (playout && [playout.serverMs, playout.mediaMs, playout.rate, playout.capMs].every(Number.isFinite)) {
        return Math.min(playout.capMs, playout.mediaMs + Math.max(0, now - playout.serverMs) * playout.rate) / 1000;
      }
      const elapsed = (now - status.baseEpochMs - targetDelayMs) / 1000;
      const available = status.liveMs / 1000 - COMMON_HEADROOM_SECONDS;
      return Number.isFinite(available) ? Math.min(elapsed, available) : elapsed;
    }

    function mediaTime(status) {
      return Math.max(0, timelineTime(status));
    }

    function clearPlayback() {
      const view = playback;
      playback = null;
      ready = false;
      target = 0;
      driftMs = null;
      if (!view) return;
      view.cancel.abort();
      if (view.frameRequest !== null) video.cancelVideoFrameCallback?.(view.frameRequest);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(view.url);
    }

    function waitForMediaEvent(object, event, signal, action) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const cleanup = () => {
          object.removeEventListener(event, success);
          object.removeEventListener('error', failed);
          signal.removeEventListener('abort', cancelled);
        };
        const success = () => { cleanup(); resolve(); };
        const failed = () => { cleanup(); reject(new Error('浏览器无法解码共享画面')); };
        const cancelled = () => { cleanup(); reject(signal.reason); };
        object.addEventListener(event, success, { once: true });
        object.addEventListener('error', failed, { once: true });
        signal.addEventListener('abort', cancelled, { once: true });
        try { action?.(); }
        catch (failure) { cleanup(); reject(failure); }
      });
    }

    function watchUrl(resource, params) {
      return '/api/watch/' + resource + (params ? '?' + new URLSearchParams(params) : '');
    }

    async function openPlayback(status, anchor, mirror) {
      clearPlayback();
      if (!window.MediaSource?.isTypeSupported(status.mime)) {
        throw new Error('此浏览器不支持共享源的视频格式');
      }
      const source = new MediaSource();
      const view = {
        id: status.id, source, mirror, url: URL.createObjectURL(source), cancel: new AbortController(),
        buffer: null, nextSeq: anchor.seq, lastTrim: 0, started: false, playPending: false, prefetch: null,
        frames: 0, lastFrame: -Infinity, framePosition: null, frameRequest: null, lastRepair: -Infinity,
      };
      playback = view;
      const signal = view.cancel.signal;
      await waitForMediaEvent(source, 'sourceopen', AbortSignal.any([signal, AbortSignal.timeout(8000)]), () => {
        video.src = view.url;
        video.load();
      });
      function frame(now, metadata) {
        if (playback !== view) return;
        view.lastFrame = now;
        view.frames++;
        view.framePosition = metadata.mediaTime;
        view.frameRequest = video.requestVideoFrameCallback(frame);
      }
      if (video.requestVideoFrameCallback) view.frameRequest = video.requestVideoFrameCallback(frame);
      view.buffer = source.addSourceBuffer(status.mime);
      if (mirror) return view;
      if (transfer.id === view.id) {
        transfer.requests++;
        transfer.started ||= performance.now();
      }
      const response = await fetch(watchUrl('init', { id: view.id }), {
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error('共享源初始化尚未就绪');
      const initialization = await readBatchBytes(view.id, response);
      await waitForMediaEvent(view.buffer, 'updateend', signal, () => view.buffer.appendBuffer(initialization));
      return view;
    }

    function anchorFor(status, seconds) {
      const anchors = status.anchors || [];
      let chosen = anchors[0];
      for (const point of anchors) {
        if (point.timeMs > seconds * 1000 - 650) break;
        chosen = point;
      }
      return chosen;
    }

    async function fetchBatch(view, seq, count) {
      const signal = view.cancel.signal;
      const query = { id: view.id, seq, count };
      if (transfer.id === view.id) {
        transfer.requests++;
        transfer.started ||= performance.now();
      }
      const response = await fetch(watchUrl('chunk', query), {
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(11000)]),
      });
      if (response.status === 410) return { expired: true };
      if ([404, 409, 429].includes(response.status)) return null;
      if (!response.ok) throw new Error('共享画面读取失败');
      const header = response.headers.get('X-Watch-Next-Seq');
      const next = header === null ? seq + 1 : Number(header);
      if (!Number.isInteger(next) || next <= seq || next > seq + count) {
        throw new Error('共享画面的片段序列无效');
      }
      const bytes = await readBatchBytes(view.id, response);
      return { bytes, next };
    }

    async function readBatchBytes(id, response) {
      const reader = response.body?.getReader();
      if (!reader) {
        const bytes = await response.arrayBuffer();
        recordDownload(id, bytes.byteLength);
        return bytes;
      }
      const chunks = [];
      let length = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        recordDownload(id, value.byteLength);
        chunks.push(value);
        length += value.byteLength;
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    }

    async function appendAvailable(view, status) {
      const seq = view.nextSeq;
      const aheadLimit = view.prefetch?.seq ?? Infinity;
      const count = Math.min(MAX_BATCH, status.lastSeq - seq + 1, aheadLimit - seq);
      let result;
      if (view.prefetch?.seq === seq) {
        const prefetch = view.prefetch;
        view.prefetch = null;
        result = await prefetch.pending;
        if (result?.error) throw result.error;
      } else if (count > 0) {
        const pending = fetchBatch(view, seq, count);
        const next = seq + count;
        const range = bufferRange(mediaTime(status));
        const catchingUp = !view.started || status.playout?.rate === 0 || !range
          || range.start > mediaTime(status) || range.end - mediaTime(status) < 2;
        if (!view.prefetch && catchingUp && status.lastSeq >= next + 2) {
          const nextCount = Math.min(MAX_BATCH, status.lastSeq - next + 1);
          view.prefetch = { seq: next, pending: fetchBatch(view, next, nextCount).catch(error => ({ error })) };
        }
        result = await pending;
      }
      if (!result) return true;
      if (result.expired) return false;
      await waitForMediaEvent(view.buffer, 'updateend', view.cancel.signal, () => view.buffer.appendBuffer(result.bytes));
      view.nextSeq = result.next;
      return true;
    }

    async function appendMirror(view, current) {
      const signal = view.cancel.signal;
      for (let index = 0; index < MAX_BATCH && current.mirrorQueue.length && current.mirrorEnabled; index++) {
        const blob = current.mirrorQueue.shift();
        current.mirrorBytes -= blob.size;
        const bytes = await blob.arrayBuffer();
        await waitForMediaEvent(view.buffer, 'updateend', AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          () => view.buffer.appendBuffer(bytes));
      }
    }

    function disableMirror(current) {
      current.mirrorEnabled = false;
      current.mirrorQueue.length = 0;
      current.mirrorBytes = 0;
    }

    async function trimPlayback(view) {
      const signal = view.cancel.signal;
      const retainAfter = video.currentTime - 22;
      if (view.buffer.buffered.length && retainAfter - view.lastTrim > 6) {
        await waitForMediaEvent(view.buffer, 'updateend', signal, () => view.buffer.remove(0, retainAfter));
        view.lastTrim = retainAfter;
      }
    }

    function requestPlay(view) {
      if (view.playPending || !video.paused || timeline?.playout?.rate === 0) return;
      view.playPending = true;
      video.play().catch(failure => {
        if (playback === view && failure.name === 'NotAllowedError') {
          playbackError = '点击播放或开启声音以继续';
          emit();
        }
      }).finally(() => { view.playPending = false; });
    }

    function align(view, status) {
      const sharedTime = timelineTime(status);
      target = Math.max(0, sharedTime);
      const buffering = status.playout?.phase === 'buffering';
      const stalled = status.playout?.phase === 'stalled' || status.playout?.phase === 'waiting';
      if (buffering || sharedTime < 0) {
        if (!video.paused) video.pause();
        driftMs = null;
        return;
      }
      const ranges = video.buffered;
      let desired = null;
      let availableAhead = 0;
      for (let i = 0; i < ranges.length; i++) {
        const start = ranges.start(i);
        const end = ranges.end(i);
        const time = Math.max(start + 0.012, target);
        if (time <= target + 0.22 && time + 0.12 < end) {
          desired = time;
          let bufferedEnd = end;
          for (let next = i + 1; next < ranges.length && ranges.start(next) - bufferedEnd <= 0.075; next++) {
            bufferedEnd = ranges.end(next);
          }
          availableAhead = bufferedEnd - time;
          break;
        }
      }
      if (desired === null || (!view.started && availableAhead < START_BUFFER_SECONDS)) {
        const aheadOfTarget = video.currentTime > target + 0.3;
        if ((stalled || aheadOfTarget) && !video.paused) video.pause();
        driftMs = null;
        return;
      }
      ready = true;
      const drift = target - video.currentTime;
      if (stalled) {
        if (!video.paused) video.pause();
        if (!video.seeking && Math.abs(drift) > 0.08) video.currentTime = desired;
        driftMs = Math.round(drift * 1000);
        return;
      }
      const now = performance.now();
      const missingFrames = view.started && now - view.lastFrame > 2200 && now - view.lastRepair > 2000
        && !video.seeking && !document.hidden;
      if (!view.started || resyncRequested || Math.abs(drift) > 0.68 || missingFrames) {
        video.currentTime = desired;
        video.playbackRate = 1;
        driftMs = Math.round((target - desired) * 1000);
        view.started = true;
        view.lastRepair = now;
        resyncRequested = false;
      } else {
        driftMs = Math.round(drift * 1000);
        video.playbackRate = Math.abs(drift) < 0.065 ? 1 : clamp(1 + 0.17 * drift, 0.94, 1.06);
      }
      requestPlay(view);
    }

    function mergeClock(status) {
      if (timeline && timeline.id === status.id && (timeline.playout?.serverMs ?? 0) > (status.playout?.serverMs ?? 0)) {
        return { ...status, playout: timeline.playout, barrier: timeline.barrier };
      }
      return status;
    }

    function applyRoomClock(status) {
      if (status.playout?.rate === 0 && !video.paused) video.pause();
      if (status.ready && playback?.buffer && !playback.buffer.updating) align(playback, status);
    }

    async function sendFeedback(session) {
      const status = timeline;
      const peerId = getPeerId();
      if (room !== session || !peerId || !status?.active || !status.playout || session.feedbackRunning
        || session.feedbackUnsupported === status.id) return;
      const sent = performance.now();
      if (status.id === session.feedbackId && sent - (session.lastFeedback || 0) < 600) return;
      const requested = status.barrier?.phase === 'waiting' && Number.isFinite(status.barrier.targetMs)
        ? status.barrier.targetMs / 1000 : mediaTime(status);
      const range = playback?.id === status.id ? bufferRange(requested) : null;
      const hidden = document.hidden;
      const payload = {
        id: status.id, peerId, hidden,
        bufferedStart: range ? Math.round(range.start * 1000) : null,
        bufferedEnd: range ? Math.round(range.end * 1000) : null,
        ready: !hidden && Boolean(range && range.start <= requested + 0.10 && requested + 0.12 < range.end),
      };
      session.feedbackRunning = true;
      session.lastFeedback = sent;
      session.feedbackId = status.id;
      try {
        const response = await fetch(watchUrl('feedback'), {
          method: 'POST', headers: HEADERS, body: JSON.stringify(payload),
          signal: AbortSignal.any([session.signal, AbortSignal.timeout(4000)]),
        });
        if (room !== session || timeline?.id !== status.id) return;
        if (response.status === 404) {
          session.feedbackUnsupported = status.id;
          return;
        }
        if (!response.ok) return;
        const clock = await response.json();
        if (room !== session || timeline?.id !== status.id || !clock.playout) return;
        updateClock(clock.serverNow, sent, performance.now());
        timeline = mergeClock({ ...timeline, playout: clock.playout, barrier: clock.barrier });
        applyRoomClock(timeline);
        if (clock.playout.rate === 1 && video.paused) refresh();
        emit();
      } catch {
        // A later heartbeat uses fresh buffer state and a new room clock sample.
      } finally {
        session.feedbackRunning = false;
      }
    }

    async function poll(session) {
      const sent = performance.now();
      let immediate = false;
      try {
        const response = await fetch(watchUrl('status'), {
          cache: 'no-store', signal: AbortSignal.any([session.signal, AbortSignal.timeout(5000)]),
        });
        if (room !== session) return;
        if (response.status === 401) {
          timeline = null;
          resetTransfer(null);
          clearPlayback();
          return;
        }
        if (!response.ok) throw new Error('暂时无法读取共享观赛状态');
        let status = await response.json();
        if (room !== session) return;
        playbackError = '';
        updateClock(status.serverNow, sent, performance.now());
        const changed = timeline?.id !== status.id;
        status = mergeClock(status);
        timeline = status;
        resetTransfer(status.id || null);
        if (!status.active || (playback && playback.id !== status.id)) clearPlayback();
        if (changed) emit();
        applyRoomClock(status);
        void sendFeedback(session);
        if (!status.ready || !Number.isFinite(status.baseEpochMs)) return;
        const nextAnchor = anchorFor(status, mediaTime(status));
        if (!nextAnchor) return;
        let view = playback;
        const mirror = (publisher?.id === status.id && publisher.mirrorEnabled) ? publisher : null;
        const ranges = video.buffered;
        const downloadedTime = ranges.length ? ranges.end(ranges.length - 1) : 0;
        const farBehind = view?.started && nextAnchor.seq > view.nextSeq
          && mediaTime(status) - downloadedTime > 3;
        if (!view || view.mirror !== mirror || (!mirror && (view.nextSeq < status.firstSeq || farBehind))) {
          view = await openPlayback(status, nextAnchor, mirror);
        }
        if (mirror) {
          await appendMirror(view, mirror);
          immediate = mirror.mirrorQueue.length > 0;
        } else {
          const previousSeq = view.nextSeq;
          if (!await appendAvailable(view, status)) {
            clearPlayback();
            return;
          }
          immediate = view.nextSeq > previousSeq && view.nextSeq <= status.lastSeq;
        }
        if (video.error) throw new Error('浏览器无法解码共享画面');
        await trimPlayback(view);
        if (room === session && playback === view) {
          align(view, timeline?.id === status.id ? timeline : status);
          void sendFeedback(session);
        }
      } catch (failure) {
        if (room !== session || session.signal.aborted) return;
        if (playback?.mirror) {
          disableMirror(playback.mirror);
          clearPlayback();
          immediate = true;
          return;
        }
        if (failure.name === 'QuotaExceededError' || (playback && !playback.buffer)
          || video.error || failure.message === '共享源初始化尚未就绪') clearPlayback();
        driftMs = null;
        playbackError = failure.name === 'TimeoutError' ? '共享连接变慢，正在重试' : failure.message;
      } finally {
        if (room === session) {
          emit();
          schedule(session, (immediate ? 10 : timeline?.active ? POLL_MS : 1000) + Math.random() * 65);
        }
      }
    }

    function schedule(session, delay) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(async () => {
        if (room !== session || session.running) return;
        session.running = true;
        try { await poll(session); }
        finally { session.running = false; }
      }, delay);
    }

    function connect() {
      if (room) return;
      room = new AbortController();
      const session = room;
      error = '';
      session.feedbackTimer = setInterval(() => { void sendFeedback(session); }, FEEDBACK_MS);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          resync();
          refresh();
        }
        void sendFeedback(session);
      }, { signal: room.signal });
      emit();
      schedule(room, 0);
    }

    function refresh() {
      if (room && !room.running) schedule(room, 0);
    }

    async function stopPublishing() {
      const current = publisher;
      publisher = null;
      if (!current) return;
      current.cancel.abort();
      disableMirror(current);
      if (current.recorder?.state !== 'inactive') current.recorder?.stop();
      for (const track of current.stream.getTracks()) track.stop();
      emit();
      if (current.id) {
        await fetch(watchUrl('stop'), {
          method: 'POST', headers: { ...HEADERS, 'X-Watch-Key': current.key },
          body: JSON.stringify({ id: current.id }), keepalive: true,
          signal: AbortSignal.timeout(5000),
        }).catch(() => {});
      }
      refresh();
    }

    async function upload(current) {
      if (current.uploading) return;
      current.uploading = true;
      const signal = current.cancel.signal;
      try {
        while (!signal.aborted && current.queue.length) {
          let bytes = 0;
          let pieces = 0;
          for (const next of current.queue) {
            if (bytes + next.size > UPLOAD_BATCH_BYTES) break;
            bytes += next.size;
            pieces++;
          }
          const blob = pieces === 1 ? current.queue[0] : new Blob(current.queue.slice(0, pieces));
          const url = watchUrl('upload', { id: current.id, seq: current.seq });
          for (let attempt = 0; ; attempt++) {
            try {
              const result = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream', 'X-Watch-Key': current.key },
                body: blob, signal: AbortSignal.any([signal, AbortSignal.timeout(8500)]),
              });
              if (result.status === 409) {
                const conflict = await result.json();
                if (conflict.error === 'upload_in_progress') throw new Error('正在确认上次上传');
                throw Object.assign(new Error('房间共享源序列已变化'), { permanent: true });
              }
              if (!result.ok && result.status < 500 && result.status !== 429) {
                throw Object.assign(new Error('房间已停止接收共享源'), { permanent: true });
              }
              if (!result.ok) throw new Error('共享画面上传失败');
              const reply = await result.json();
              if (reply.nextSeq !== current.seq + 1) {
                throw Object.assign(new Error('房间共享源序列已变化'), { permanent: true });
              }
              break;
            } catch (failure) {
              if (signal.aborted) return;
              if (failure.permanent || attempt >= 3) throw failure;
              await sleep(150 * 2 ** attempt);
            }
          }
          current.queue.splice(0, pieces);
          current.queuedBytes -= bytes;
          current.seq++;
        }
      } catch (failure) {
        error = failure.message;
        await stopPublishing();
      } finally {
        current.uploading = false;
      }
    }

    async function publish({ sourceToken } = {}) {
      if (!room || !getPeerId() || selecting || publisher) return false;
      const mime = MIMES.find(candidate => window.MediaRecorder?.isTypeSupported(candidate));
      if (!mime || !navigator.mediaDevices?.getDisplayMedia || !sourceToken) {
        error = '此浏览器无法共享指定直播标签页';
        emit();
        return false;
      }
      const owner = room;
      selecting = true;
      error = '';
      emit();
      let stream;
      let started;
      try {
        // MediaRecorder fixes its target bitrate at construction. Choose the
        // tier once per epoch; changing audience never resets the room clock.
        const profile = captureProfile(getMemberCount());
        let controller;
        if (window.CaptureController?.prototype.setFocusBehavior) {
          try {
            controller = new CaptureController();
            controller.setFocusBehavior('focus-capturing-application');
          } catch {
            controller = undefined;
          }
        }
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser', width: { ideal: profile.width, max: profile.width },
            height: { ideal: profile.height, max: profile.height }, frameRate: { ideal: profile.fps, max: profile.fps } },
          audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
          controller,
        });
        if (room !== owner) return false;
        const [track] = stream.getVideoTracks();
        function currentSurfaceMatches() {
          const handle = track?.getCaptureHandle?.();
          return track?.getSettings().displaySurface === 'browser' && handle?.origin === location.origin
            && handle.handle === sourceToken;
        }
        if (!currentSurfaceMatches()) throw new Error('请选择刚打开的「影院赛事播出页」标签页');
        if (!stream.getAudioTracks().length) throw new Error('请重新共享并勾选「共享标签页音频」');
        track.contentHint = 'motion';
        stream.getAudioTracks()[0].contentHint = 'music';
        const recorderOptions = { mimeType: mime, videoBitsPerSecond: profile.videoBps, audioBitsPerSecond: profile.audioBps };
        let recorder;
        try { recorder = new MediaRecorder(stream, { ...recorderOptions, videoKeyFrameIntervalDuration: 1000 }); }
        catch { recorder = new MediaRecorder(stream, recorderOptions); }
        const response = await fetch(watchUrl('start'), {
          method: 'POST', headers: HEADERS, body: JSON.stringify({ peerId: getPeerId(), mime }),
          signal: AbortSignal.timeout(7000),
        });
        if (!response.ok) throw new Error(response.status === 409 ? '房间已有共享源' : '房间暂时无法开启共享');
        const { id, uploadKey } = await response.json();
        const current = {
          id, key: uploadKey, stream, recorder, profile, cancel: new AbortController(),
          queue: [], queuedBytes: 0, seq: 0, uploading: false, startedAt:performance.now(), encodedSamples:[],
          mirrorQueue: [], mirrorBytes: 0, mirrorEnabled: true,
        };
        if (room !== owner) {
          await fetch(watchUrl('stop'), {
            method: 'POST', headers: { ...HEADERS, 'X-Watch-Key': uploadKey }, body: JSON.stringify({ id }),
          }).catch(() => {});
          return false;
        }
        publisher = current;
        started = current;
        recorder.addEventListener('dataavailable', ({ data }) => {
          if (!data.size || publisher !== current) return;
          current.encodedSamples.push({now:performance.now(),bytes:data.size});
          if (current.mirrorEnabled) {
            current.mirrorBytes += data.size;
            if (current.mirrorBytes > MAX_UPLOAD_BYTES || current.mirrorQueue.length >= 60) {
              disableMirror(current);
            } else {
              current.mirrorQueue.push(data);
            }
          }
          current.queuedBytes += data.size;
          const parts = Math.ceil(data.size / UPLOAD_PART_BYTES);
          if (current.queuedBytes > MAX_UPLOAD_BYTES || current.queue.length + parts > 25) {
            error = '上行网络跟不上直播录制，共享已停止';
            void stopPublishing();
            return;
          }
          for (let offset = 0; offset < data.size; offset += UPLOAD_PART_BYTES) {
            current.queue.push(data.slice(offset, offset + UPLOAD_PART_BYTES));
          }
          void upload(current);
        });
        recorder.addEventListener('error', () => {
          if (publisher !== current) return;
          error = '浏览器无法继续录制共享源';
          void stopPublishing();
        });
        for (const media of stream.getTracks()) media.addEventListener('ended', () => {
          if (publisher === current) void stopPublishing();
        }, { once: true });
        track.addEventListener('capturehandlechange', () => {
          if (publisher !== current || currentSurfaceMatches()) return;
          error = '已离开授权的直播源标签页，共享已停止';
          void stopPublishing();
        });
        recorder.start(300);
        refresh();
        return true;
      } catch (failure) {
        error = failure.name === 'NotAllowedError' ? '已取消标签页共享' : failure.message;
        if (started && publisher === started) await stopPublishing();
        return false;
      } finally {
        if (stream && publisher?.stream !== stream) for (const track of stream.getTracks()) track.stop();
        selecting = false;
        emit();
      }
    }

    function disconnect() {
      clearInterval(room?.feedbackTimer);
      room?.abort();
      room = null;
      clearTimeout(pollTimer);
      void stopPublishing();
      timeline = null;
      resetTransfer(null);
      playbackError = '';
      clockSamples.length = 0;
      clearPlayback();
      emit();
    }

    function setMuted(muted) {
      video.muted = Boolean(muted);
      if (ready && playback) requestPlay(playback);
      emit();
    }

    function resync() {
      resyncRequested = true;
      if (playback && timeline) align(playback, timeline);
      emit();
    }

    return { video, connect, refresh, publish, stopPublishing, disconnect, setMuted, resync };
  };
}());
