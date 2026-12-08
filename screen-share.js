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

    const statsTimer = setInterval(async () => {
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
    }, 2000);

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
      const preferred = hasAudio && MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : '';
      if (!preferred || typeof MediaRecorder !== 'function') {
        throw new Error('当前浏览器不支持 WebM HTTP 中继录制，请改用 WebRTC P2P 模式。');
      }
      const bitrate = computePerViewerBitrateBps({
        viewerCount: 1,
        maxBandwidthMbps: bwMbps,
        maxBitrateMbps: brMbps,
      });
      let stopped = false, watchId = '', uploadKey = '', seq = 0, recorder = null;
      const queue = [];
      let sending = false;

      async function drain() {
        if (sending || stopped || !watchId) return;
        sending = true;
        while (!stopped && queue.length) {
          const bytes = queue[0];
          try {
            const res = await fetch(`/api/watch/upload?id=${encodeURIComponent(watchId)}&seq=${seq}`, {
              method: 'POST',
              headers: { 'content-type': 'application/octet-stream', 'x-watch-key': uploadKey },
              body: bytes,
            });
            if (!res.ok) throw Error('upload_failed');
            queue.shift();
            seq++;
          } catch {
            stopped = true;
            if (!closed) onEnded('relay_upload_error');
            break;
          }
        }
        sending = false;
      }

      fetch('/api/watch/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ peerId, mime: preferred }),
      })
        .then(r => r.ok ? r.json() : Promise.reject(new Error('watch_start_failed')))
        .then(info => {
          if (stopped || closed) return;
          watchId = info.id;
          uploadKey = info.uploadKey;
          recorder = new MediaRecorder(stream, { mimeType: preferred, bitsPerSecond: Math.min(bitrate, 8_000_000) });
          recorder.ondataavailable = async e => {
            if (stopped || closed || !e.data || !e.data.size) return;
            const buf = new Uint8Array(await e.data.arrayBuffer());
            for (let off = 0; off < buf.byteLength; off += 384 * 1024) {
              queue.push(buf.subarray(off, Math.min(buf.byteLength, off + 384 * 1024)));
            }
            void drain();
          };
          recorder.start(450);
        })
        .catch(() => {
          if (!closed) onEnded('relay_start_error');
        });

      return {
        stop() {
          stopped = true;
          try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch {}
          if (watchId && uploadKey) {
            fetch('/api/watch/stop', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-watch-key': uploadKey },
              body: JSON.stringify({ id: watchId }),
              keepalive: true,
            }).catch(() => {});
          }
        },
      };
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
      let timer = null, ms = null, sb = null, urlObj = '', seq = -1, watchId = '', initDone = false;
      const abortCtrl = new AbortController();
      const chunks = [];
      function flush() {
        if (!sb || sb.updating || !chunks.length || closed) return;
        try {
          sb.appendBuffer(chunks.shift());
        } catch {
          chunks.length = 0;
        }
      }
      async function poll() {
        if (closed) return;
        try {
          const res = await fetch('/api/watch/status', { cache: 'no-store', signal: abortCtrl.signal });
          if (!res.ok || closed) return;
          const st = await res.json();
          if (!st.active || !st.ready || closed) return;
          if (watchId !== st.id) {
            watchId = st.id;
            initDone = false;
            chunks.length = 0;
            seq = Math.max(0, st.lastSeq - 2);
            if (!window.MediaSource || !MediaSource.isTypeSupported(st.mime)) return;
            sb?.removeEventListener('updateend', flush);
            sb = null;
            if (urlObj) {
              URL.revokeObjectURL(urlObj);
              urlObj = '';
            }
            ms = new MediaSource();
            urlObj = URL.createObjectURL(ms);
            video.srcObject = null;
            video.src = urlObj;
            ms.addEventListener('sourceopen', () => {
              if (closed || ms.readyState !== 'open') return;
              sb = ms.addSourceBuffer(st.mime);
              sb.mode = 'segments';
              sb.addEventListener('updateend', flush);
              flush();
            }, { once: true });
            video.play().catch(() => {});
          }
          if (sb && !initDone) {
            const initRes = await fetch(`/api/watch/init?id=${encodeURIComponent(watchId)}`, { cache: 'no-store', signal: abortCtrl.signal });
            if (initRes.ok) {
              chunks.push(await initRes.arrayBuffer());
              initDone = true;
              flush();
            }
          }
          if (sb && initDone && seq <= st.lastSeq) {
            const cRes = await fetch(`/api/watch/chunk?id=${encodeURIComponent(watchId)}&seq=${seq}&count=4`, { cache: 'no-store', signal: abortCtrl.signal });
            if (cRes.ok) {
              const nextHeader = Number(cRes.headers.get('x-watch-next-seq'));
              chunks.push(await cRes.arrayBuffer());
              if (Number.isFinite(nextHeader) && nextHeader > seq) seq = nextHeader;
              else seq++;
              if (video.buffered.length) {
                const end = video.buffered.end(video.buffered.length - 1);
                if (end - video.currentTime > 3.5) video.currentTime = end - 1.2;
              }
              flush();
              onReady(null);
            } else if (cRes.status === 410) {
              seq = Math.max(0, st.lastSeq - 1);
            }
          }
        } catch {}
        finally {
          if (!closed) timer = setTimeout(poll, 450);
        }
      }
      void poll();
      relayStop = () => {
        clearTimeout(timer);
        abortCtrl.abort();
        sb?.removeEventListener('updateend', flush);
        sb = null;
        ms = null;
        if (video) {
          video.pause();
          video.removeAttribute('src');
          video.load();
        }
        if (urlObj) {
          URL.revokeObjectURL(urlObj);
          urlObj = '';
        }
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
