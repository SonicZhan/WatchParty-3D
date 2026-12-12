'use strict';
(() => {
  const LIMITS = Object.freeze({
    minBandwidthMbps: 7.5,
    maxBandwidthMbps: 100,
    defaultBandwidthMbps: 15,
    minBitrateMbps: 1.5,
    maxBitrateMbps: 10,
    defaultBitrateMbps: 2.5,
  });

  const CAPTURE_PRESETS = Object.freeze({
    '1080p30': Object.freeze({ width: 1920, height: 1080, fps: 30, label: '1080p 30fps（推荐）' }),
    '1080p60': Object.freeze({ width: 1920, height: 1080, fps: 60, label: '1080p 60fps（游戏）' }),
    '1440p30': Object.freeze({ width: 2560, height: 1440, fps: 30, label: '2K 原画 30fps' }),
  });

  const CODEC_ORDER = Object.freeze({
    detail: ['video/vp9', 'video/av1', 'video/h264', 'video/vp8'],
    motion: ['video/h264', 'video/vp9', 'video/av1', 'video/vp8'],
  });

  function clampLimit(raw, min, max, fallback) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.round(n * 2) / 2;
    return Math.min(max, Math.max(min, rounded));
  }

  function resolvePreset(preset) {
    return CAPTURE_PRESETS[preset] || CAPTURE_PRESETS['1080p30'];
  }

  function resolveQualityMode(mode) {
    return mode === 'motion' ? 'motion' : 'detail';
  }

  function computePerViewerBitrateBps({ viewerCount, maxBandwidthMbps, maxBitrateMbps }) {
    const n = Math.max(1, Number(viewerCount) || 1);
    const bw = clampLimit(maxBandwidthMbps, LIMITS.minBandwidthMbps, LIMITS.maxBandwidthMbps, LIMITS.defaultBandwidthMbps);
    const br = clampLimit(maxBitrateMbps, LIMITS.minBitrateMbps, LIMITS.maxBitrateMbps, LIMITS.defaultBitrateMbps);
    const effectiveMbps = Math.max(0.35, Math.min(br, bw / n));
    return Math.round(effectiveMbps * 1_000_000);
  }

  function tuneScreenShareSdp(sdp, { maxBitrateBps = 2_500_000 } = {}) {
    if (typeof sdp !== 'string' || !sdp) return sdp;
    const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
    const maxBps = Math.max(350_000, Math.round(Number(maxBitrateBps) || 2_500_000));
    const maxKbps = Math.max(350, Math.round(maxBps / 1000));
    const startKbps = Math.min(maxKbps, Math.max(1500, Math.round(maxKbps * 0.75)));
    const minKbps = Math.min(startKbps, Math.max(800, Math.round(maxKbps * 0.4)));

    const lines = sdp.split(/\r?\n/);
    const sections = [];
    let current = [];
    for (const line of lines) {
      if (line.startsWith('m=') && current.length) {
        sections.push(current);
        current = [line];
      } else {
        current.push(line);
      }
    }
    if (current.length) sections.push(current);

    function upsertFmtpParam(fmtpValue, key, val) {
      const re = new RegExp(`(?:^|;\\s*)${key}=[^;\\s]*`, 'i');
      const cleaned = fmtpValue.replace(re, '').replace(/^;\s*|;\s*$/g, '').trim();
      return cleaned ? `${cleaned};${key}=${val}` : `${key}=${val}`;
    }

    const tunedSections = sections.map(sec => {
      const head = sec[0] || '';
      if (head.startsWith('m=video')) {
        const videoPts = new Set();
        for (const l of sec) {
          const m = l.match(/^a=rtpmap:(\d+)\s+([a-zA-Z0-9-]+)\//);
          if (m && ['vp9', 'av1', 'h264', 'vp8'].includes(m[2].toLowerCase())) {
            videoPts.add(m[1]);
          }
        }
        const seenFmtp = new Set();
        const filtered = sec.filter(l => !/^b=(?:AS|TIAS):/i.test(l));
        const out = [];
        let bwInserted = false;
        const insertBw = () => {
          out.push(`b=AS:${maxKbps}`, `b=TIAS:${maxKbps * 1000}`);
          bwInserted = true;
        };
        for (const l of filtered) {
          const fmtp = l.match(/^a=fmtp:(\d+)\s*(.*)$/);
          if (fmtp && videoPts.has(fmtp[1])) {
            seenFmtp.add(fmtp[1]);
            let val = fmtp[2] || '';
            val = upsertFmtpParam(val, 'x-google-start-bitrate', startKbps);
            val = upsertFmtpParam(val, 'x-google-min-bitrate', minKbps);
            val = upsertFmtpParam(val, 'x-google-max-bitrate', maxKbps);
            out.push(`a=fmtp:${fmtp[1]} ${val}`);
            continue;
          }
          out.push(l);
          if (!bwInserted && l.startsWith('c=')) {
            insertBw();
          }
        }
        if (!bwInserted) {
          out.splice(1, 0, `b=AS:${maxKbps}`, `b=TIAS:${maxKbps * 1000}`);
        }
        for (const pt of videoPts) {
          if (seenFmtp.has(pt)) continue;
          const idx = out.findIndex(l => l.startsWith(`a=rtpmap:${pt} `));
          const extra = `a=fmtp:${pt} x-google-start-bitrate=${startKbps};x-google-min-bitrate=${minKbps};x-google-max-bitrate=${maxKbps}`;
          if (idx >= 0) out.splice(idx + 1, 0, extra);
          else out.push(extra);
        }
        return out;
      }

      if (head.startsWith('m=audio')) {
        const opusPts = new Set();
        for (const l of sec) {
          const m = l.match(/^a=rtpmap:(\d+)\s+opus\//i);
          if (m) opusPts.add(m[1]);
        }
        return sec.map(l => {
          const fmtp = l.match(/^a=fmtp:(\d+)\s*(.*)$/);
          if (!fmtp || !opusPts.has(fmtp[1])) return l;
          let val = fmtp[2] || '';
          val = upsertFmtpParam(val, 'stereo', '1');
          val = upsertFmtpParam(val, 'sprop-stereo', '1');
          val = upsertFmtpParam(val, 'maxaveragebitrate', '128000');
          return `a=fmtp:${fmtp[1]} ${val}`;
        });
      }

      return sec;
    });

    return tunedSections.flat().join(eol);
  }

  function preferVideoCodecs(pc, qualityMode = 'detail') {
    if (!pc || typeof pc.getTransceivers !== 'function') return;
    const getCaps = window.RTCRtpSender?.getCapabilities || window.RTCRtpTransceiver?.getCapabilities;
    if (typeof getCaps !== 'function') return;
    try {
      const caps = getCaps('video');
      if (!caps?.codecs?.length) return;
      const order = CODEC_ORDER[resolveQualityMode(qualityMode)];
      const rank = codec => {
        const mime = String(codec?.mimeType || '').toLowerCase();
        const i = order.indexOf(mime);
        if (i >= 0) return i;
        if (mime === 'video/rtx') return 10;
        if (mime === 'video/red' || mime === 'video/ulpfec') return 11;
        return 20;
      };
      const sorted = caps.codecs.slice().sort((a, b) => rank(a) - rank(b));
      for (const transceiver of pc.getTransceivers()) {
        const kind = transceiver.sender?.track?.kind || transceiver.receiver?.track?.kind;
        if (kind === 'video' && typeof transceiver.setCodecPreferences === 'function') {
          transceiver.setCodecPreferences(sorted);
        }
      }
    } catch {}
  }

  async function captureDisplayMedia({ includeAudio = true, preset = '1080p30' } = {}) {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      const secureHint = !window.isSecureContext
        ? '当前页面不是 HTTPS 或本机 localhost，浏览器禁止屏幕共享（麦克风与共享屏幕均需要 HTTPS）。'
        : '当前浏览器不支持屏幕共享（getDisplayMedia）。';
      throw new Error(secureHint);
    }
    const spec = resolvePreset(preset);
    const videoConstraint = {
      width: { ideal: spec.width, max: spec.width },
      height: { ideal: spec.height, max: spec.height },
      frameRate: { ideal: spec.fps, max: spec.fps },
      resizeMode: 'none',
    };
    const hiFiAudio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    };
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraint,
        audio: includeAudio ? hiFiAudio : false,
      });
    } catch (err) {
      if (includeAudio && err && ['OverconstrainedError', 'NotSupportedError', 'TypeError'].includes(err.name)) {
        try {
          return await navigator.mediaDevices.getDisplayMedia({ video: videoConstraint, audio: true });
        } catch (err2) {
          if (['OverconstrainedError', 'NotSupportedError'].includes(err2?.name)) {
            return await navigator.mediaDevices.getDisplayMedia({ video: videoConstraint, audio: false });
          }
          throw err2;
        }
      }
      if (err && err.name === 'OverconstrainedError') {
        return await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: spec.width }, height: { ideal: spec.height }, frameRate: { ideal: spec.fps } },
          audio: Boolean(includeAudio),
        });
      }
      throw err;
    }
  }

  function formatCaptureError(err) {
    if (!err) return '无法开启屏幕共享。';
    if (err.name === 'NotAllowedError') return '已取消屏幕共享授权或未选择画面。';
    if (err.name === 'NotFoundError') return '未检测到可共享的显示器或窗口。';
    if (err.name === 'AbortError') return '屏幕共享已取消。';
    return err.message || '开启屏幕共享失败。';
  }

  function createScreenSharePublisher({
    stream,
    sessionId,
    peerId,
    transport = 'p2p',
    iceServers = [],
    maxBandwidthMbps = LIMITS.defaultBandwidthMbps,
    maxBitrateMbps = LIMITS.defaultBitrateMbps,
    preset = '1080p30',
    qualityMode = 'detail',
    sendSignal = () => {},
    onEnded = () => {},
    onStats = () => {},
  }) {
    let closed = false;
    let bwMbps = clampLimit(maxBandwidthMbps, LIMITS.minBandwidthMbps, LIMITS.maxBandwidthMbps, LIMITS.defaultBandwidthMbps);
    let brMbps = clampLimit(maxBitrateMbps, LIMITS.minBitrateMbps, LIMITS.maxBitrateMbps, LIMITS.defaultBitrateMbps);
    const mode = resolveQualityMode(qualityMode);
    const spec = resolvePreset(preset);
    const pcs = new Map();
    const pendingIce = new Map();
    const prevStats = new Map();
    let relayHandle = null;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try { videoTrack.contentHint = mode === 'motion' ? 'motion' : 'detail'; } catch {}
      videoTrack.addEventListener('ended', () => {
        if (!closed) onEnded('browser_track_ended');
      });
    }

    function currentBitrateBps() {
      return computePerViewerBitrateBps({
        viewerCount: Math.max(1, pcs.size),
        maxBandwidthMbps: bwMbps,
        maxBitrateMbps: brMbps,
      });
    }

    async function applySenderBitrate(pc) {
      const bitrate = currentBitrateBps();
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue;
        try {
          const params = sender.getParameters() || {};
          if (!Array.isArray(params.encodings) || !params.encodings.length) {
            params.encodings = [{}];
          }
          params.degradationPreference = 'maintain-resolution';
          params.encodings[0].maxBitrate = bitrate;
          params.encodings[0].scaleResolutionDownBy = 1;
          params.encodings[0].maxFramerate = spec.fps;
          params.encodings[0].priority = 'high';
          params.encodings[0].networkPriority = 'high';
          try {
            await sender.setParameters(params);
          } catch {
            delete params.encodings[0].priority;
            delete params.encodings[0].networkPriority;
            try {
              await sender.setParameters(params);
            } catch {
              const basic = sender.getParameters() || { encodings: [{}] };
              if (!basic.encodings?.length) basic.encodings = [{}];
              basic.encodings[0].maxBitrate = bitrate;
              await sender.setParameters(basic).catch(() => {});
            }
          }
        } catch {}
      }
      return bitrate;
    }

    function rebalance() {
      const bitrate = currentBitrateBps();
      for (const pc of pcs.values()) {
        void applySenderBitrate(pc);
      }
      onStats({ viewerCount: pcs.size, perViewerBitrateBps: bitrate });
    }

    const statsTimer = transport === 'p2p' ? setInterval(async () => {
      if (closed || transport !== 'p2p' || !pcs.size) return;
      let width = 0, height = 0, fps = 0, codec = '', limitation = '', maxKbps = 0;
      const now = performance.now();
      for (const [id, pc] of pcs) {
        try {
          const report = await pc.getStats();
          for (const item of report.values()) {
            if (item.type === 'outbound-rtp' && item.kind === 'video') {
              width = Math.max(width, Number(item.frameWidth) || 0);
              height = Math.max(height, Number(item.frameHeight) || 0);
              fps = Math.max(fps, Math.round(Number(item.framesPerSecond) || 0));
              if (item.qualityLimitationReason && item.qualityLimitationReason !== 'none') {
                limitation = item.qualityLimitationReason;
              }
              const codecInfo = item.codecId ? report.get(item.codecId) : null;
              if (codecInfo?.mimeType) codec = codecInfo.mimeType.replace(/^video\//i, '').toUpperCase();
              const prev = prevStats.get(id);
              const bytes = Number(item.bytesSent) || 0;
              if (prev && now > prev.now) {
                const kbps = Math.round(((bytes - prev.bytes) * 8) / (now - prev.now));
                if (kbps > maxKbps) maxKbps = kbps;
              }
              prevStats.set(id, { now, bytes });
            }
          }
        } catch {}
      }
      if (width && height) {
        onStats({
          viewerCount: pcs.size,
          perViewerBitrateBps: currentBitrateBps(),
          width,
          height,
          fps,
          kbps: maxKbps,
          codec,
          limitation,
        });
      }
    }, 2000) : null;

    async function addViewer(viewerId) {
      if (closed || transport !== 'p2p' || !viewerId || viewerId === peerId || pcs.has(viewerId)) return;
      const pc = new RTCPeerConnection({ iceServers: Array.isArray(iceServers) ? iceServers : [] });
      pcs.set(viewerId, pc);
      pendingIce.set(viewerId, []);
      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }
      preferVideoCodecs(pc, mode);
      pc.onicecandidate = event => {
        if (closed) return;
        sendSignal({ to: viewerId, sessionId, candidate: event.candidate ? event.candidate.toJSON() : null });
      };
      pc.oniceconnectionstatechange = () => {
        if (!closed && ['connected', 'completed'].includes(pc.iceConnectionState)) {
          void applySenderBitrate(pc);
        }
      };
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState)) {
          removeViewer(viewerId);
        }
      };
      rebalance();
      try {
        const offer = await pc.createOffer();
        if (closed || pcs.get(viewerId) !== pc) return;
        const bitrate = currentBitrateBps();
        const tunedSdp = tuneScreenShareSdp(offer.sdp, { maxBitrateBps: bitrate, qualityMode: mode });
        try {
          await pc.setLocalDescription({ type: offer.type, sdp: tunedSdp });
        } catch {
          await pc.setLocalDescription(offer);
        }
        await applySenderBitrate(pc);
        sendSignal({ to: viewerId, sessionId, description: pc.localDescription.toJSON() });
      } catch {
        removeViewer(viewerId);
      }
    }

    function removeViewer(viewerId) {
      const pc = pcs.get(viewerId);
      if (!pc) return;
      pcs.delete(viewerId);
      pendingIce.delete(viewerId);
      prevStats.delete(viewerId);
      try { pc.close(); } catch {}
      rebalance();
    }

    async function handleSignal(msg) {
      if (closed || transport !== 'p2p' || msg?.sessionId !== sessionId) return;
      const from = msg.from;
      const pc = pcs.get(from);
      if (!pc) return;
      try {
        if (msg.description?.type === 'answer') {
          await pc.setRemoteDescription(msg.description);
          const queued = pendingIce.get(from) || [];
          pendingIce.set(from, []);
          for (const candidate of queued) {
            await pc.addIceCandidate(candidate).catch(() => {});
          }
          await applySenderBitrate(pc);
        } else if (Object.hasOwn(msg, 'candidate')) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(msg.candidate).catch(() => {});
          } else {
            pendingIce.get(from)?.push(msg.candidate);
          }
        }
      } catch {}
    }

    function startRelayUpload() {
      const hasAudio = stream.getAudioTracks().length > 0;
      const preferred = hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8';
      const bitrate = computePerViewerBitrateBps({
        viewerCount: 1, maxBandwidthMbps: bwMbps, maxBitrateMbps: brMbps,
      });
      const queue = [];
      let stopped = false, watchId = '', uploadKey = '', seq = 0, recorder = null;
      let sending = false, queuedBytes = 0, currentUpload = null, wakeRetry = null;
      let canReplace = false, reductions = 0, slowParts = 0, recordingBps = bitrate;
      const maxAge = 6500;

      function release() {
        if (!watchId || !uploadKey) return;
        fetch('/api/watch/stop', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-watch-key': uploadKey },
          body: JSON.stringify({ id: watchId }), keepalive: true,
        }).catch(() => {});
        watchId = uploadKey = '';
      }
      function discardRecording() {
        queue.length = queuedBytes = seq = slowParts = 0;
        if (!recorder) return;
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
        try { if (recorder.state !== 'inactive') recorder.stop(); } catch {}
        recorder = null;
      }
      function stop(reason) {
        if (stopped) return;
        stopped = true;
        currentUpload?.abort();
        wakeRetry?.();
        discardRecording();
        release();
        if (reason && !closed) onEnded(reason);
      }
      function delay(ms) {
        return new Promise(resolve => {
          const timer = setTimeout(done, ms);
          function done() { clearTimeout(timer); wakeRetry = null; resolve(); }
          wakeRetry = done;
        });
      }
      async function upload(part) {
        // A lost acknowledgement is safe to retry with the same seq and identical bytes.
        for (let attempt = 0; !stopped && attempt < 4; attempt++) {
          const remaining = maxAge - (performance.now() - part.at);
          if (remaining <= 0) break;
          const controller = currentUpload = new AbortController();
          const timer = setTimeout(() => controller.abort(), Math.min(3500, remaining));
          let wait = 150 * 2 ** attempt;
          try {
            const res = await fetch(`/api/watch/upload?id=${encodeURIComponent(watchId)}&seq=${seq}`, {
              method: 'POST', signal: controller.signal,
              headers: { 'content-type': 'application/octet-stream', 'x-watch-key': uploadKey },
              body: part.blob,
            });
            const info = await res.json();
            if (res.ok) return info.nextSeq === seq + 1;
            if (res.status === 429) {
              wait = Math.max(50, Number(info.retryAfterMs) || Number(res.headers.get('retry-after')) * 1000 || wait);
            } else if (!(res.status === 409 && info.error === 'upload_in_progress') &&
                       res.status !== 408 && res.status < 500) return false;
          } catch {
            if (stopped) return false;
          } finally {
            clearTimeout(timer);
            currentUpload = null;
          }
          if (attempt === 3 || stopped || performance.now() - part.at + wait >= maxAge) break;
          await delay(wait);
        }
        return false;
      }
      async function drain() {
        if (sending || stopped || !watchId) return;
        sending = true;
        try {
          while (!stopped && queue.length) {
            const part = queue[0];
            if (!await upload(part)) return stop('relay_upload_error');
            if (stopped) return;
            queue.shift();
            queuedBytes -= part.blob.size;
            seq++;
            slowParts = queue.length && performance.now() - part.at >= 1500 ? slowParts + 1 : 0;
            if (slowParts >= 2 && canReplace && reductions < 2 && recordingBps > 750000) {
              // MediaRecorder bitrate is fixed at construction. Start a separate decodable
              // stream instead of dropping arbitrary WebM bytes from the current one.
              reductions++;
              recordingBps = Math.max(750000, Math.floor(recordingBps * 0.6));
              discardRecording();
              await start();
            }
          }
        } catch {
          stop('relay_upload_error');
        } finally {
          sending = false;
        }
      }
      async function start() {
        if (typeof MediaRecorder !== 'function' || !MediaRecorder.isTypeSupported(preferred)) {
          throw Error('unsupported_webm');
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        let info;
        try {
          const res = await fetch('/api/watch/start', {
            method: 'POST', signal: controller.signal,
            headers: { 'content-type': 'application/json', ...(watchId && { 'x-watch-key': uploadKey }) },
            body: JSON.stringify({ peerId, sessionId, mime: preferred, replaceId: watchId || undefined }),
          });
          if (!res.ok) throw Error('watch_start_failed');
          info = await res.json();
        } finally {
          clearTimeout(timer);
        }
        watchId = info.id;
        uploadKey = info.uploadKey;
        canReplace = info.canReplace === true;
        if (closed || stopped) return release();
        // Leave room for WebM overhead and variable-size keyframes. Defaults cover older servers.
        const rate = Number(info.uploadBytesPerSecond) > 0 ? info.uploadBytesPerSecond : 640 * 1024;
        const bitsPerSecond = recordingBps = Math.min(recordingBps, Math.floor(rate * 8 * 0.8));
        const partSize = Math.min(384 * 1024, Number(info.maxUploadBytes) > 0 ? info.maxUploadBytes : 384 * 1024);
        recorder = new MediaRecorder(stream, { mimeType: preferred, bitsPerSecond });
        recorder.onerror = () => stop('relay_recording_error');
        recorder.onstop = () => stop('relay_recording_error');
        recorder.ondataavailable = ({ data }) => {
          if (stopped || closed || !data?.size) return;
          const at = performance.now();
          if (queuedBytes + data.size > 4 * 1024 * 1024 || queue.length + Math.ceil(data.size / partSize) > 24 ||
              (queue.length && at - queue[0].at > maxAge)) return stop('relay_backlog');
          // Synchronous Blob slices preserve recorder event order without copying to JS buffers.
          queuedBytes += data.size;
          for (let off = 0; off < data.size; off += partSize) {
            queue.push({ blob: data.slice(off, off + partSize), at });
          }
          void drain();
        };
        recorder.start(450);
        onStats({ perViewerBitrateBps: bitsPerSecond, codec: 'VP8', limitation: reductions ? 'bandwidth' : '' });
      }
      start().catch(() => stop('relay_start_error'));
      return { stop };
    }
    if (transport === 'relay') {
      relayHandle = startRelayUpload();
    }

    return {
      addViewer,
      removeViewer,
      handleSignal,
      updateLimits({ maxBandwidthMbps: nextBw, maxBitrateMbps: nextBr }) {
        bwMbps = clampLimit(nextBw, LIMITS.minBandwidthMbps, LIMITS.maxBandwidthMbps, bwMbps);
        brMbps = clampLimit(nextBr, LIMITS.minBitrateMbps, LIMITS.maxBitrateMbps, brMbps);
        rebalance();
      },
      stop() {
        if (closed) return;
        closed = true;
        clearInterval(statsTimer);
        relayHandle?.stop();
        relayHandle = null;
        for (const pc of pcs.values()) {
          try { pc.close(); } catch {}
        }
        pcs.clear();
        pendingIce.clear();
        prevStats.clear();
        for (const t of stream.getTracks()) {
          try { t.stop(); } catch {}
        }
      },
    };
  }

  function createScreenShareReceiver({
    video,
    sessionId,
    sharerId,
    transport = 'p2p',
    iceServers = [],
    maxBitrateMbps = LIMITS.defaultBitrateMbps,
    sendSignal = () => {},
    onReady = () => {},
    onStats = () => {},
  }) {
    let closed = false;
    let pc = null;
    const pendingIce = [];
    let relayStop = null;
    let statsTimer = null;
    let prevBytes = 0, prevAt = 0;

    if (transport === 'p2p') {
      pc = new RTCPeerConnection({ iceServers: Array.isArray(iceServers) ? iceServers : [] });
      pc.onicecandidate = event => {
        if (closed) return;
        sendSignal({ to: sharerId, sessionId, candidate: event.candidate ? event.candidate.toJSON() : null });
      };
      pc.ontrack = event => {
        if (closed || !video) return;
        const stream = event.streams?.[0] || new MediaStream([event.track]);
        if (video.srcObject !== stream) video.srcObject = stream;
        video.play().catch(() => {});
        onReady(stream);
      };
      statsTimer = setInterval(async () => {
        if (closed || !pc) return;
        try {
          const report = await pc.getStats();
          const now = performance.now();
          for (const item of report.values()) {
            if (item.type === 'inbound-rtp' && item.kind === 'video') {
              const width = Number(item.frameWidth) || Number(video?.videoWidth) || 0;
              const height = Number(item.frameHeight) || Number(video?.videoHeight) || 0;
              const fps = Math.round(Number(item.framesPerSecond) || 0);
              const bytes = Number(item.bytesReceived) || 0;
              const kbps = prevAt && now > prevAt ? Math.round(((bytes - prevBytes) * 8) / (now - prevAt)) : 0;
              prevBytes = bytes;
              prevAt = now;
              const codecInfo = item.codecId ? report.get(item.codecId) : null;
              const codec = codecInfo?.mimeType ? codecInfo.mimeType.replace(/^video\//i, '').toUpperCase() : '';
              if (width && height) onStats({ width, height, fps, kbps, codec });
            }
          }
        } catch {}
      }, 2000);
    } else {
      let timer = null, sb = null, urlObj = '', seq = -1, watchId = '', initDone = false;
      const abortCtrl = new AbortController();
      const request = url => fetch(url, { cache: 'no-store',
        signal: AbortSignal.any([abortCtrl.signal, AbortSignal.timeout(6000)]) });

      function reset() {
        sb = null;
        watchId = '';
        initDone = false;
        if (urlObj) {
          video.pause();
          video.removeAttribute('src');
          video.load();
          URL.revokeObjectURL(urlObj);
          urlObj = '';
        }
      }
      function catchUp() {
        if (closed || !sb?.buffered.length) return;
        const end = sb.buffered.end(sb.buffered.length - 1);
        if (end - video.currentTime > 3.5 || video.currentTime < sb.buffered.start(0)) {
          video.currentTime = Math.max(sb.buffered.start(sb.buffered.length - 1), end - 1.2);
        }
      }
      function open(st) {
        reset();
        const anchor = st.anchors?.at(-1);
        if (!anchor || !window.MediaSource?.isTypeSupported(st.mime)) return;
        watchId = st.id;
        seq = anchor.seq;
        const source = new MediaSource();
        const url = urlObj = URL.createObjectURL(source);
        video.srcObject = null;
        source.addEventListener('sourceopen', () => {
          if (closed || url !== urlObj || source.readyState !== 'open') return;
          try {
            sb = source.addSourceBuffer(st.mime);
            sb.mode = 'segments';
            sb.addEventListener('updateend', catchUp);
            sb.addEventListener('error', () => { if (url === urlObj) reset(); }, { once: true });
          } catch { reset(); }
        }, { once: true });
        video.src = url;
        video.play().catch(() => {});
      }
      async function poll() {
        if (closed) return;
        let delay = 450;
        try {
          const res = await request('/api/watch/status');
          if (!res.ok || closed) return;
          const st = await res.json();
          if (closed) return;
          if (!st.active || !st.ready) {
            if (watchId && watchId !== st.id) reset();
            return;
          }
          if (watchId !== st.id || seq < st.firstSeq) {
            open(st);
            delay = 100;
            return;
          }
          // At most one append in flight. Download only when the decoder can accept the next bytes.
          if (!sb || sb.updating) return;
          const target = sb;
          if (initDone && target.buffered.length && video.currentTime - target.buffered.start(0) > 25) {
            target.remove(0, video.currentTime - 15);
            delay = 100;
            return;
          }
          if (initDone && seq > st.lastSeq) return;
          const path = initDone ? 'chunk' : 'init';
          const suffix = initDone ? `&seq=${seq}&count=4` : '';
          const part = await request(`/api/watch/${path}?id=${encodeURIComponent(watchId)}${suffix}`);
          if (!part.ok) {
            if (part.status === 410 && target === sb) reset();
            return;
          }
          const bytes = await part.arrayBuffer();
          if (closed || target !== sb) return;
          try { target.appendBuffer(bytes); } catch { reset(); return; }
          if (initDone) {
            const next = Number(part.headers.get('x-watch-next-seq'));
            seq = Number.isSafeInteger(next) && next > seq ? next : seq + 1;
            onReady(null);
          }
          initDone = true;
          if (seq <= st.lastSeq) delay = 80;
        } catch (error) {
          if (!closed && (error.name === 'TimeoutError' || error.name === 'AbortError')) reset();
        }
        finally {
          if (!closed) timer = setTimeout(poll, delay);
        }
      }
      void poll();
      relayStop = () => {
        clearTimeout(timer);
        abortCtrl.abort();
        reset();
      };
    }
    async function handleSignal(msg) {
      if (closed || transport !== 'p2p' || !pc || msg?.sessionId !== sessionId || msg?.from !== sharerId) return;
      try {
        if (msg.description?.type === 'offer') {
          await pc.setRemoteDescription(msg.description);
          const queued = pendingIce.splice(0, pendingIce.length);
          for (const candidate of queued) {
            await pc.addIceCandidate(candidate).catch(() => {});
          }
          const answer = await pc.createAnswer();
          if (closed) return;
          const tunedSdp = tuneScreenShareSdp(answer.sdp, {
            maxBitrateBps: Math.round((Number(maxBitrateMbps) || LIMITS.defaultBitrateMbps) * 1_000_000),
          });
          try {
            await pc.setLocalDescription({ type: answer.type, sdp: tunedSdp });
          } catch {
            await pc.setLocalDescription(answer);
          }
          sendSignal({ to: sharerId, sessionId, description: pc.localDescription.toJSON() });
        } else if (Object.hasOwn(msg, 'candidate')) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(msg.candidate).catch(() => {});
          } else {
            pendingIce.push(msg.candidate);
          }
        }
      } catch {}
    }

    return {
      handleSignal,
      stop() {
        if (closed) return;
        closed = true;
        clearInterval(statsTimer);
        relayStop?.();
        if (pc) {
          try { pc.close(); } catch {}
          pc = null;
        }
        if (video) {
          video.pause();
          video.srcObject = null;
        }
      },
    };
  }

  window.SCREEN_SHARE_LIMITS = LIMITS;
  window.SCREEN_SHARE_PRESETS = CAPTURE_PRESETS;
  window.computePerViewerBitrateBps = computePerViewerBitrateBps;
  window.tuneScreenShareSdp = tuneScreenShareSdp;
  window.preferVideoCodecs = preferVideoCodecs;
  window.captureDisplayMedia = captureDisplayMedia;
  window.formatCaptureError = formatCaptureError;
  window.createScreenSharePublisher = createScreenSharePublisher;
  window.createScreenShareReceiver = createScreenShareReceiver;
})();
