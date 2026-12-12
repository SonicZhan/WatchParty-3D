(function () {
  'use strict';

  function makeSeatOcclusion(plan) {
    if (!plan?.seats) return () => 0;
    const cells = new Map();
    const key = (x, z) => Math.floor(x) + ',' + Math.floor(z);
    for (const seat of plan.seats) {
      const sin = Math.sin(seat.yaw);
      const cos = Math.cos(seat.yaw);
      const x = seat.x - sin * 0.20;
      const z = seat.z - cos * 0.20;
      const entry = { x, z, sin, cos, y: seat.baseY };
      const indexes = new Set();
      for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) {
        indexes.add(key(x + dx, z + dz));
      }
      for (const index of indexes) {
        const group = cells.get(index);
        if (group) group.push(entry);
        else cells.set(index, [entry]);
      }
    }
    return (listener, source) => {
      const dx = source.x - listener.x;
      const dz = source.z - listener.z;
      const dy = source.y - listener.y;
      const steps = Math.ceil(Math.hypot(dx, dz) / 0.15);
      for (let i = 3; i < steps - 2; i++) {
        const x = listener.x + dx * i / steps;
        const y = listener.y + dy * i / steps;
        const z = listener.z + dz * i / steps;
        for (const back of cells.get(key(x, z)) || []) {
          const sx = x - back.x;
          const sz = z - back.z;
          if (y > back.y + 0.36 && y < back.y + 0.89
            && Math.abs(sx * back.cos - sz * back.sin) < 0.25
            && Math.abs(sx * back.sin + sz * back.cos) < 0.085) return 0.68;
        }
      }
      return 0;
    };
  }

  const PCM_HEADER = 36;
  const PCM_BYTES = 1280;
  const PCM_RATE = 16000;
  const PCM_DURATION = PCM_BYTES / 2 / PCM_RATE;
  const WORKLET_URL = new URL('voice-worklet.js', document.currentScript.src);
  const MARK_SOUND_URL = new URL('assets/audio/codex-complete.wav', document.currentScript.src);
  const CUE_SOUND_URLS = {
    'mic-on': new URL('assets/audio/kook-mic-on.mp3', document.currentScript.src),
    'mic-off': new URL('assets/audio/kook-mic-off.mp3', document.currentScript.src),
    'ptt-start': new URL('assets/audio/kook-ptt-start.mp3', document.currentScript.src),
    'ptt-end': new URL('assets/audio/kook-ptt-end.mp3', document.currentScript.src),
    join: new URL('assets/audio/kook-user-join.mp3', document.currentScript.src),
  };

  function sourceOffset(listener, source) {
    if (!listener || !source) return null;
    const dx = source.x - listener.x;
    const dz = source.z - listener.z;
    const distance = Math.hypot(dx, (source.y ?? 0) - (listener.y ?? 0), dz);
    if (!Number.isFinite(distance) || distance >= 23) return null;
    const yaw = Number.isFinite(listener.yaw) ? listener.yaw : 0;
    const fade = Math.min(1, (23 - distance) / 8);
    return {
      gain: fade / (1 + (Math.max(0, distance - 0.65) / 4.45) ** 1.7),
      pan: 0.88 * (-Math.cos(yaw) * dx + Math.sin(yaw) * dz) / Math.max(1.15, Math.hypot(dx, dz)),
    };
  }

  window.createRoomVoice = function createRoomVoice({
    sendSignal, onStatus = () => {}, notify = () => {}, iceServers = [],
    occlusion, plan, sendPcm, sendFallback, getPeerVolume = () => 1, getSfxVolume = () => 1,
  } = {}) {
    const sfxScale = () => Math.max(0, Math.min(1, Number(getSfxVolume()) || 0));
    const peers = new Map();
    const markSounds = new Set();
    const cueSounds = new Set();
    const cueBuffers = new Map();
    const obstruction = occlusion || makeSeatOcclusion(plan);
    const Audio = window.AudioContext || window.webkitAudioContext;
    const available = Boolean(Audio && (window.RTCPeerConnection || sendFallback));
    let identity = '';
    let pcmFanoutId = '';
    let members = new Set();
    let privateMembers = new Set();
    let mode = 'off';
    let muted = false;
    let held = false;
    let pending = false;
    let error = '';
    let disposed = false;
    let request = 0;
    let input = null;
    let denoiser = null;
    let noiseEnabled = true;
    let noiseFailed = false;
    let noiseMode = 'off';
    let localSource = null;
    let localMeter = null;
    let meterSink = null;
    let capture = null;
    let captureSink = null;
    let captureModule = null;
    let forceRelay = false;
    let context = null;
    let spatial = null;
    let lastUpdate = -Infinity;
    let previousStatus = '';
    let markBuffer = null;
    let markSession = 0;
    let spatialEnabled = true;
    let deafened = false;
    let inputDeviceId = '';
    let outputDeviceId = '';

    function streamTrack() {
      const track = (denoiser?.stream || input)?.getAudioTracks()[0];
      return track?.readyState === 'live' ? track : null;
    }

    function publish() {
      const track = streamTrack();
      let connections = 0;
      let receiving = 0;
      let relaying = 0;
      for (const peer of peers.values()) {
        if (peer.pc?.connectionState === 'connected') connections++;
        if (peer.wantRelay) relaying++;
        if (peer.audio && (peer.usingPcm || (peer.track?.readyState === 'live' && !peer.track.muted))) receiving++;
      }
      const next = {
        mode, muted, active: Boolean(track), transmitting: Boolean(track?.enabled), pending, error,
        receiving, connections, relaying, forceRelay, supported: available, listening: context?.state === 'running', noiseMode,
        spatialEnabled, deafened,
      };
      const value = JSON.stringify(next);
      if (value !== previousStatus) {
        previousStatus = value;
        onStatus(next);
      }
    }

    function applyTransmit() {
      const track = streamTrack();
      const transmitting = Boolean(identity) && (mode === 'open' || (mode === 'ptt' && held));
      const rawTrack = input?.getAudioTracks()[0];
      if (rawTrack) rawTrack.enabled = transmitting;
      if (track) track.enabled = transmitting;
      if (!track?.enabled) localMeter?.reset();
      syncCapture();
      publish();
    }

    function syncCapture() {
      if (!capture) return;
      const enabled = Boolean(streamTrack()?.enabled) && [...peers.values()].some((peer) => peer.sendRelay);
      if (capture.enabled === enabled) return;
      capture.enabled = enabled;
      capture.port.postMessage(enabled);
    }

    async function attachCapture(stream) {
      if (!sendPcm || !context?.audioWorklet || !window.AudioWorkletNode) return;
      try {
        captureModule ??= context.audioWorklet.addModule(WORKLET_URL.href);
        await captureModule;
        if (stream !== input || !localSource || disposed || capture) return;
        capture = new AudioWorkletNode(context, 'cinema-voice-capture', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
          channelCount: 1, channelCountMode: 'explicit',
        });
        captureSink = context.createGain();
        captureSink.gain.value = 0;
        localSource.connect(capture).connect(captureSink).connect(context.destination);
        capture.port.onmessage = ({ data }) => {
          if (stream !== input || !streamTrack()?.enabled || data.byteLength !== PCM_BYTES) return;
          for (const peer of peers.values()) {
            if (!peer.sendRelay) continue;
            // Only servers advertising the shared destination can relay one upload to all subscribers.
            sendPcm(pcmFanoutId || peer.id, data);
            if (pcmFanoutId) break;
          }
        };
        syncCapture();
      } catch {
        captureModule = null;
        error = '兼容语音发送尚不可用';
        publish();
      }
    }

    function audioGraph(peer) {
      if (!context || peer.audio) return;
      try {
        const meter = createSpeechMeter(context);
        const tone = context.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = 11000;
        const volume = context.createGain();
        volume.gain.value = !deafened && !spatialEnabled ? 1 : 0;
        const userGain = context.createGain();
        userGain.gain.value = getPeerVolume(peer.id);
        const pan = context.createStereoPanner?.() || null;
        const direct = context.createGain();
        const pcm = context.createGain();
        direct.gain.value = forceRelay ? 0 : 1;
        pcm.gain.value = 0;
        direct.connect(tone);
        pcm.connect(tone);
        direct.connect(meter.input);
        pcm.connect(meter.input);
        meter.output.connect(meterSink);
        tone.connect(volume);
        volume.connect(userGain);
        if (pan) userGain.connect(pan).connect(context.destination);
        else userGain.connect(context.destination);
        peer.audio = { direct, pcm, playback: null, source: null, meter, tone, volume, userGain, pan };
        lastUpdate = -Infinity;
        if (spatial) updateSpatial(spatial.listener, spatial.positions);
      } catch {
        error = '无法建立语音播放设备';
      }
    }

    function attachDirect(peer) {
      audioGraph(peer);
      const chain = peer.audio;
      if (!chain || !peer.track || chain.source) return;
      const stream = new MediaStream([peer.track]);
      // Chromium pulls remote WebRTC media through an active element.
      const playback = document.createElement('audio');
      playback.muted = true;
      playback.srcObject = stream;
      void playback.play().catch(() => {});
      chain.playback = playback;
      chain.source = context.createMediaStreamSource(stream);
      chain.source.connect(chain.direct);
    }

    function dropDirect(chain) {
      chain.source?.disconnect();
      chain.playback?.pause();
      if (chain.playback) chain.playback.srcObject = null;
      chain.playback = chain.source = null;
    }

    function disposeAudio(peer) {
      const chain = peer.audio;
      if (!chain) return;
      dropDirect(chain);
      chain.direct.disconnect();
      chain.pcm.disconnect();
      chain.meter.disconnect();
      chain.tone.disconnect();
      chain.volume.disconnect();
      chain.userGain.disconnect();
      chain.pan?.disconnect();
      peer.audio = null;
    }

    async function resumeAudio() {
      if (!Audio || disposed) return false;
      try {
        if (!context) {
          context = new Audio();
          if (outputDeviceId && typeof context.setSinkId === 'function') {
            context.setSinkId(outputDeviceId).catch(() => {});
          }
          meterSink = context.createGain();
          meterSink.gain.value = 0;
          meterSink.connect(context.destination);
          context.addEventListener('statechange', publish);
        }
        const started = context.resume();
        void loadMarkSound();
        for (const peer of peers.values()) {
          attachDirect(peer);
          if (peer.audio?.playback?.paused) void peer.audio.playback.play().catch(() => {});
        }
        await started;
        publish();
        return context.state === 'running';
      } catch {
        error = '语音播放未启用';
        publish();
        return false;
      }
    }

    function loadMarkSound() {
      markBuffer ??= fetch(MARK_SOUND_URL)
        .then(response => {
          if (!response.ok) throw new Error('Could not load room mark sound');
          return response.arrayBuffer();
        })
        .then(buffer => context.decodeAudioData(buffer))
        .catch(() => {
          markBuffer = null;
          return null;
        });
      return markBuffer;
    }

    function disposeMark(sound) {
      if (!markSounds.delete(sound)) return;
      sound.clip.onended = null;
      sound.clip.stop();
      sound.clip.disconnect();
      sound.volume.disconnect();
      sound.userGain.disconnect();
      sound.pan?.disconnect();
    }

    function markVolume(playerId) {
      const base = playerId && playerId !== identity ? getPeerVolume(playerId) : 1;
      return base * sfxScale();
    }

    async function playMark(origin, listener = spatial?.listener, playerId) {
      if (deafened || sfxScale() <= 0 || !sourceOffset(listener, origin) || !Audio || disposed) return false;
      const requestedAt = performance.now();
      const session = markSession;
      if (context?.state !== 'running') {
        // An incoming mark has no user gesture. Drop it instead of letting
        // autoplay replay old marks the next time the user touches the page.
        if (navigator.userActivation && !navigator.userActivation.isActive) return false;
        if (!await resumeAudio() || session !== markSession || disposed) return false;
      }
      const buffer = await loadMarkSound();
      if (!buffer || session !== markSession || disposed || performance.now() - requestedAt > 1000) return false;
      const offset = sourceOffset(spatial?.listener || listener, origin);
      if (!offset) return false;
      const clip = context.createBufferSource();
      clip.buffer = buffer;
      const volume = context.createGain();
      const userGain = context.createGain();
      userGain.gain.value = markVolume(playerId);
      const pan = context.createStereoPanner?.() || null;
      clip.connect(volume).connect(userGain);
      if (pan) userGain.connect(pan).connect(context.destination);
      else userGain.connect(context.destination);
      const sound = { clip, volume, userGain, pan, origin, playerId };
      applySpatialGain(sound, offset, context.currentTime, 0, true);
      markSounds.add(sound);
      clip.onended = () => disposeMark(sound);
      clip.start();
      return true;
    }

    const SYNTH_CUES = {
      'mic-on': [[523.25, 0, 0.065, 0.55], [698.46, 0.055, 0.085, 0.6]],
      'mic-off': [[587.33, 0, 0.065, 0.55], [440, 0.055, 0.09, 0.5]],
      'ptt-start': [[659.25, 0, 0.055, 0.45]],
      'ptt-end': [[493.88, 0, 0.06, 0.4]],
      join: [[523.25, 0, 0.08, 0.5], [659.25, 0.065, 0.09, 0.55], [783.99, 0.13, 0.12, 0.6]],
    };

    function loadCueSound(name) {
      const url = Object.hasOwn(CUE_SOUND_URLS, name) ? CUE_SOUND_URLS[name] : null;
      if (!url || !context) return Promise.resolve(null);
      let pendingBuffer = cueBuffers.get(name);
      if (!pendingBuffer) {
        pendingBuffer = fetch(url)
          .then(response => {
            if (response.status === 404) {
              const err = new Error('Cue asset missing');
              err.missing = true;
              throw err;
            }
            if (!response.ok) throw new Error('Could not load cue sound');
            return response.arrayBuffer();
          })
          .then(buffer => context.decodeAudioData(buffer))
          .catch(err => {
            if (!err?.missing) cueBuffers.delete(name);
            return null;
          });
        cueBuffers.set(name, pendingBuffer);
      }
      return pendingBuffer;
    }

    function disposeCue(sound) {
      if (!cueSounds.delete(sound)) return;
      sound.clip.onended = null;
      try { sound.clip.stop(); } catch {}
      sound.clip.disconnect();
      sound.gain.disconnect();
    }

    function playSynthCue(name, level) {
      const tones = SYNTH_CUES[name];
      if (!tones || !context || typeof context.createOscillator !== 'function') return false;
      const start = context.currentTime;
      for (const [freq, offset, dur, amp] of tones) {
        const osc = context.createOscillator();
        const gain = context.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start + offset);
        const peak = Math.max(0.0002, level * amp * 0.45);
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(peak, start + offset + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + dur);
        osc.connect(gain).connect(context.destination);
        const sound = { clip: osc, gain };
        cueSounds.add(sound);
        osc.onended = () => disposeCue(sound);
        osc.start(start + offset);
        osc.stop(start + offset + dur + 0.01);
      }
      return true;
    }

    async function playCue(name) {
      if (!Object.hasOwn(CUE_SOUND_URLS, name) || deafened || sfxScale() <= 0 || !Audio || disposed) return false;
      const requestedAt = performance.now();
      const session = markSession;
      if (context?.state !== 'running') {
        if (navigator.userActivation && !navigator.userActivation.isActive) return false;
        if (!await resumeAudio() || session !== markSession || disposed) return false;
      }
      const buffer = await loadCueSound(name);
      const level = sfxScale();
      if (deafened || level <= 0 || session !== markSession || disposed || performance.now() - requestedAt > 1000) return false;
      if (!buffer) return playSynthCue(name, level);
      const clip = context.createBufferSource();
      clip.buffer = buffer;
      const gain = context.createGain();
      gain.gain.value = level;
      clip.connect(gain).connect(context.destination);
      const sound = { clip, gain };
      cueSounds.add(sound);
      clip.onended = () => disposeCue(sound);
      clip.start();
      return true;
    }

    function refreshSender(peer) {
      const transceiver = peer.pc?.getTransceivers().find((entry) => entry.receiver.track.kind === 'audio');
      if (!transceiver) return Promise.resolve();
      const track = streamTrack();
      if (transceiver.sender.track === track) return Promise.resolve();
      return transceiver.sender.replaceTrack(track);
    }

    function refreshAllSenders() {
      for (const peer of peers.values()) {
        refreshSender(peer).catch(() => {
          if (peers.get(peer.id) === peer) {
            error = '未能为一个语音连接更新麦克风';
            publish();
          }
        });
      }
    }

    let pendingPromise = null;
    function stopInput() {
      request++;
      pending = false;
      pendingPromise = null;
      localSource?.disconnect();
      localMeter?.disconnect();
      if (capture) {
        capture.port.onmessage = null;
        capture.port.postMessage(null);
        capture.port.close();
        capture.disconnect();
        captureSink.disconnect();
        capture = captureSink = null;
      }
      localSource = localMeter = null;
      const stream = input;
      input = null;
      denoiser?.close();
      denoiser = null;
      noiseMode = 'off';
      for (const track of stream?.getTracks() || []) track.stop();
      refreshAllSenders();
    }

    async function setMode(next, {requestMicrophone = false, startMuted = false} = {}) {
      if (disposed || !['off', 'ptt', 'open'].includes(next)) return false;
      error = '';
      if (next !== mode) {
        muted = next === 'open' && startMuted;
        held = false;
      }
      mode = next;
      if (next === 'off' || muted) {
        held = false;
        stopInput();
        publish();
        return true;
      }
      if (next === 'ptt' && !requestMicrophone && !held && !streamTrack() && !pending) {
        publish();
        return true;
      }
      if (!available || !navigator.mediaDevices?.getUserMedia) {
        mode = 'off';
        error = '当前浏览器或页面无法访问麦克风';
        notify(error);
        publish();
        return false;
      }

      // Call resume from the same user gesture that changed the voice mode.
      void resumeAudio();
      if (streamTrack()) {
        applyTransmit();
        return true;
      }
      if (pending && pendingPromise) {
        applyTransmit();
        const acquired = await pendingPromise;
        return acquired && mode !== 'off';
      }
      pending = true;
      const current = ++request;
      publish();
      const acquire = (async () => {
      try {
        const audioConstraints = {
          echoCancellation: true,
          noiseSuppression: noiseEnabled && (noiseFailed || !window.createNoiseSuppressor),
          autoGainControl: true,
        };
        if (inputDeviceId) audioConstraints.deviceId = { ideal: inputDeviceId };
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: false,
        });
        if (request !== current || disposed || mode === 'off') {
          for (const track of stream.getTracks()) track.stop();
          return false;
        }
        input = stream;
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('No live microphone track');
        track.enabled = false;
        if (noiseEnabled && !noiseFailed && window.createNoiseSuppressor) {
          let candidate;
          try {
            candidate = await window.createNoiseSuppressor(stream);
            await track.applyConstraints({echoCancellation:true, noiseSuppression:false, autoGainControl:true});
            if (track.getSettings().noiseSuppression !== false) throw Error('native suppression cannot be disabled');
            if (request !== current || disposed || mode === 'off' || input !== stream) {
              candidate.close();
              return false;
            }
            denoiser = candidate;
            noiseMode = 'rnnoise';
            candidate.node.onprocessorerror = () => {
              if (denoiser !== candidate) return;
              noiseFailed = true;
              const previousMode = mode;
              stopInput();
              void setMode(previousMode, {requestMicrophone:true});
            };
          } catch {
            candidate?.close();
            if (request !== current || disposed || mode === 'off' || input !== stream) return false;
            try { await track.applyConstraints({echoCancellation:true, noiseSuppression:true, autoGainControl:true}); } catch {}
            if (request !== current || disposed || mode === 'off' || input !== stream) return false;
            noiseMode = track.getSettings?.().noiseSuppression === true ? 'browser' : 'unavailable';
          }
        } else if (!noiseEnabled) {
          try { await track.applyConstraints({echoCancellation:true, noiseSuppression:false, autoGainControl:true}); } catch {}
          if (request !== current || disposed || mode === 'off' || input !== stream) return false;
          noiseMode = 'off';
        } else {
          noiseMode = track.getSettings?.().noiseSuppression === true ? 'browser' : 'unavailable';
        }
        pending = false;
        if (context) {
          localMeter = createSpeechMeter(context);
          localSource = context.createMediaStreamSource(denoiser?.stream || stream);
          localSource.connect(localMeter.input);
          localMeter.output.connect(meterSink);
          void attachCapture(stream);
        }
        track.addEventListener('ended', () => {
          if (input !== stream) return;
          stopInput();
          mode = 'off';
          held = false;
          error = '麦克风连接已断开，可重新开启语音';
          notify(error);
          publish();
        }, { once: true });
        applyTransmit();
        refreshAllSenders();
        return true;
      } catch {
        if (current !== request) return false;
        stopInput();
        mode = 'off';
        held = false;
        error = '麦克风未开启，请检查浏览器权限';
        notify(error);
        publish();
        return false;
      } finally {
        if (pendingPromise === acquire) pendingPromise = null;
      }
      })();
      pendingPromise = acquire;
      return await acquire;
    }

    function setMuted(value) {
      if (disposed || mode !== 'open') return false;
      muted = Boolean(value);
      return setMode('open');
    }

    function setNoiseEnabled(value) {
      const next = Boolean(value);
      if (next === noiseEnabled) return;
      noiseEnabled = next;
      noiseFailed = false;
      if (!input && !pending) return;
      const previousMode = mode;
      stopInput();
      void setMode(previousMode, {requestMicrophone: previousMode === 'open' || held});
    }

    function setPtt(pressed) {
      held = Boolean(pressed && identity) && mode === 'ptt';
      if (held && !streamTrack() && !pending) return setMode('ptt');
      if (held) void resumeAudio();
      applyTransmit();
    }

    function selectAudio(peer, pcm) {
      peer.usingPcm = pcm;
      if (!peer.audio) return;
      const now = context.currentTime;
      peer.audio.direct.gain.setTargetAtTime(pcm || forceRelay ? 0 : 1, now, 0.012);
      peer.audio.pcm.gain.setTargetAtTime(pcm ? 1 : 0, now, 0.012);
    }

    function requestRelay(peer, enabled) {
      if (peer.wantRelay === enabled) {
        selectAudio(peer, peer.usingPcm);
        return;
      }
      peer.wantRelay = enabled;
      sendFallback?.({ to: peer.id, enabled });
      if (!enabled) {
        peer.playhead = 0;
        selectAudio(peer, false);
      } else {
        selectAudio(peer, peer.usingPcm);
      }
      publish();
    }

    function updateRelay(peer) {
      clearTimeout(peer.relayTimer);
      if (!sendFallback) return;
      if (forceRelay || !peer.pc || peer.pc.connectionState === 'failed') {
        requestRelay(peer, true);
        return;
      }
      const ready = peer.pc.connectionState === 'connected';
      if (ready && !peer.wantRelay) {
        selectAudio(peer, false);
        return;
      }
      peer.relayTimer = setTimeout(() => {
        if (peers.get(peer.id) === peer) requestRelay(peer, forceRelay || peer.pc?.connectionState !== 'connected');
      }, ready ? 900 : 3200);
    }

    function setForceRelay(enabled) {
      forceRelay = Boolean(enabled && sendFallback);
      for (const peer of peers.values()) updateRelay(peer);
      publish();
    }

    function handlePcm(packet) {
      if (!(packet instanceof ArrayBuffer) || packet.byteLength !== PCM_HEADER + PCM_BYTES
        || !context || context.state !== 'running') return;
      const id = String.fromCharCode(...new Uint8Array(packet, 0, PCM_HEADER));
      const peer = peers.get(id);
      if (!peer?.wantRelay) return;
      audioGraph(peer);
      if (!peer.audio) return;
      const now = context.currentTime;
      if (peer.playhead - now > 0.24) return;
      if (peer.playhead < now + 0.008) peer.playhead = now + 0.055;
      const data = new DataView(packet, PCM_HEADER);
      const buffer = context.createBuffer(1, PCM_BYTES / 2, PCM_RATE);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = data.getInt16(i * 2, true) / 32768;
      const part = context.createBufferSource();
      part.buffer = buffer;
      part.connect(peer.audio.pcm);
      part.onended = () => part.disconnect();
      part.start(peer.playhead);
      peer.playhead += PCM_DURATION;
      if (!peer.usingPcm) {
        selectAudio(peer, true);
        publish();
      }
      clearTimeout(peer.pcmTimeout);
      peer.pcmTimeout = setTimeout(() => {
        selectAudio(peer, false);
        publish();
      }, 320);
    }

    function signal(peer, payload) {
      if (!disposed && identity && peers.get(peer.id) === peer) sendSignal?.({ to: peer.id, ...payload });
    }

    function requiresRelay(id) {
      return privateMembers.has(identity) || privateMembers.has(id);
    }

    function createPeer(id) {
      const privatePair = requiresRelay(id);
      let pc = null;
      if (!privatePair && window.RTCPeerConnection) {
        try { pc = new RTCPeerConnection({ iceServers }); }
        catch (failure) { if (!sendFallback) throw failure; }
      }
      const peer = {
        id, pc, privatePair, polite: identity > id, offering: false, receivingAnswer: false, ignoreOffer: false,
        pendingCandidates: [], chain: Promise.resolve(), track: null, audio: null,
        restartTimer: null, restartAttempts: 0, occlusionAt: -Infinity, blocked: 0,
        wantRelay: false, sendRelay: false, usingPcm: false, relayTimer: null, playhead: 0, pcmTimeout: null,
      };
      peers.set(id, peer);
      updateRelay(peer);
      if (!pc) return peer;
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) signal(peer, { candidate: candidate.toJSON() });
      };
      pc.onnegotiationneeded = async () => {
        try {
          peer.offering = true;
          await pc.setLocalDescription();
          if (pc.localDescription) signal(peer, { description: pc.localDescription.toJSON() });
        } catch {
          if (pc.signalingState !== 'closed') publish();
        } finally {
          peer.offering = false;
        }
      };
      pc.ontrack = ({ track }) => {
        if (track.kind !== 'audio') return;
        if (peer.audio) dropDirect(peer.audio);
        peer.track = track;
        attachDirect(peer);
        track.addEventListener('unmute', publish);
        track.addEventListener('mute', publish);
        track.addEventListener('ended', publish, { once: true });
        publish();
      };
      pc.onconnectionstatechange = () => {
        clearTimeout(peer.restartTimer);
        updateRelay(peer);
        if (pc.connectionState === 'connected') peer.restartAttempts = 0;
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          if (peer.restartAttempts < 3) peer.restartTimer = setTimeout(() => {
            if (peers.get(id) !== peer || pc.connectionState === 'connected') return;
            peer.restartAttempts++;
            try { pc.restartIce(); } catch { /* The room can be reconnecting as well. */ }
          }, pc.connectionState === 'failed' ? 800 : 3000);
        }
        publish();
      };
      // One endpoint creates the audio m-line; the other attaches its sender
      // to the corresponding transceiver when accepting that initial offer.
      if (!peer.polite) pc.addTransceiver(streamTrack() || 'audio', { direction: 'sendrecv' });
      return peer;
    }

    function dropPeer(peer) {
      peers.delete(peer.id);
      clearTimeout(peer.restartTimer);
      clearTimeout(peer.relayTimer);
      clearTimeout(peer.pcmTimeout);
      disposeAudio(peer);
      if (peer.pc) {
        peer.pc.onconnectionstatechange = peer.pc.onicecandidate = null;
        peer.pc.ontrack = peer.pc.onnegotiationneeded = null;
        peer.pc.close();
      }
      syncCapture();
    }

    function syncMembers() {
      for (const peer of peers.values()) {
        if (!identity || !members.has(peer.id) || peer.privatePair !== requiresRelay(peer.id)) dropPeer(peer);
      }
      if (identity && available) {
        for (const id of members) if (id !== identity && !peers.has(id)) {
          try { createPeer(id); } catch { error = '无法建立语音连接'; }
        }
      }
      publish();
    }

    function setIdentity(id, servers, fanoutId) {
      id = typeof id === 'string' ? id : '';
      pcmFanoutId = id && typeof fanoutId === 'string' && fanoutId.length === PCM_HEADER ? fanoutId : '';
      if (Array.isArray(servers)) iceServers = servers;
      if (id !== identity) {
        markSession++;
        for (const sound of cueSounds) disposeCue(sound);
      cueBuffers.clear();
      for (const sound of markSounds) disposeMark(sound);
        for (const peer of peers.values()) dropPeer(peer);
        if (identity) {
          members.clear();
          privateMembers.clear();
        }
        identity = id;
        held = false;
      }
      syncMembers();
      applyTransmit();
    }

    function setPeers(list, privateIds) {
      privateMembers = new Set(privateIds);
      members = new Set((list || []).map((entry) => typeof entry === 'string' ? entry : entry?.id)
        .filter((id) => typeof id === 'string' && id && id !== identity));
      syncMembers();
    }

    function handleSignal({ from, description, candidate, enabled } = {}) {
      const peer = peers.get(from);
      if (!peer || !identity || disposed) return Promise.resolve();
      if (typeof enabled === 'boolean') {
        peer.sendRelay = enabled;
        syncCapture();
        return Promise.resolve();
      }
      const { pc } = peer;
      if (!pc) return Promise.resolve();
      // Apply messages from a given peer in wire order, including candidates
      // that can arrive before the offer/answer has been installed.
      peer.chain = peer.chain.then(async () => {
        if (peers.get(from) !== peer) return;
        if (description) {
          const ready = !peer.offering && (pc.signalingState === 'stable' || peer.receivingAnswer);
          peer.ignoreOffer = !peer.polite && description.type === 'offer' && !ready;
          if (peer.ignoreOffer) return;
          peer.receivingAnswer = description.type === 'answer';
          try { await pc.setRemoteDescription(description); }
          finally { peer.receivingAnswer = false; }
          for (const queued of peer.pendingCandidates.splice(0)) {
            await pc.addIceCandidate(queued).catch(() => {});
          }
          if (description.type === 'offer') {
            const audio = pc.getTransceivers().find((entry) => entry.receiver.track.kind === 'audio');
            if (audio && audio.direction !== 'sendrecv') audio.direction = 'sendrecv';
            await refreshSender(peer);
            await pc.setLocalDescription();
            if (pc.localDescription) signal(peer, { description: pc.localDescription.toJSON() });
          }
        } else if (candidate && !peer.ignoreOffer) {
          if (pc.remoteDescription) await pc.addIceCandidate(candidate);
          else if (peer.pendingCandidates.length < 64) peer.pendingCandidates.push(candidate);
        }
      }).catch(() => {
        if (peers.get(from) === peer && pc.signalingState !== 'closed') {
          error = '未能应用一个语音连接信令';
          publish();
        }
      });
      return peer.chain;
    }

    function applySpatialGain({ volume, pan }, offset, time, blocked, immediate = false) {
      if (!offset || immediate) {
        // Target automation only approaches zero. Cancel it at the cutoff so both
        // the direct and PCM inputs to the shared distance gain become silent.
        volume.gain.cancelScheduledValues(time);
        volume.gain.setValueAtTime(offset ? offset.gain * (1 - 0.58 * blocked) : 0, time);
        if (offset) pan?.pan.setValueAtTime(offset.pan, time);
        return;
      }
      volume.gain.setTargetAtTime(offset.gain * (1 - 0.58 * blocked), time, 0.075);
      pan?.pan.setTargetAtTime(offset.pan, time, 0.06);
    }

    function updateSpatial(listener, positions) {
      spatial = { listener, positions };
      if (!context) return;
      const time = context.currentTime;
      if (time - lastUpdate < 0.03) return;
      lastUpdate = time;
      if (deafened) {
        for (const sound of cueSounds) disposeCue(sound);
        for (const sound of markSounds) {
          sound.volume.gain.cancelScheduledValues(time);
          sound.volume.gain.setValueAtTime(0, time);
        }
        for (const peer of peers.values()) {
          if (!peer.audio) continue;
          peer.audio.volume.gain.cancelScheduledValues(time);
          peer.audio.volume.gain.setValueAtTime(0, time);
        }
        return;
      }
      for (const sound of markSounds) {
        applySpatialGain(sound, sourceOffset(listener, sound.origin), time, 0);
      }
      if (!spatialEnabled) {
        for (const peer of peers.values()) {
          if (!peer.audio) continue;
          peer.audio.volume.gain.setTargetAtTime(1, time, 0.04);
          peer.audio.pan?.pan.setTargetAtTime(0, time, 0.04);
          peer.audio.tone.frequency.setTargetAtTime(11000, time, 0.05);
        }
        return;
      }
      for (const peer of peers.values()) {
        if (!peer.audio) continue;
        const source = positions instanceof Map ? positions.get(peer.id) : positions?.[peer.id];
        const offset = sourceOffset(listener, source);
        if (!offset) {
          applySpatialGain(peer.audio, null, time, 0);
          peer.occlusionAt = -Infinity;
          continue;
        }
        if (time - peer.occlusionAt >= 0.14) {
          peer.occlusionAt = time;
          peer.blocked = Math.max(0, Math.min(1, obstruction(listener, source) || 0));
        }
        applySpatialGain(peer.audio, offset, time, peer.blocked);
        peer.audio.tone.frequency.setTargetAtTime(11000 - 9200 * peer.blocked, time, 0.095);
      }
    }

    function applyDirectAudioModes() {
      if (!context) return;
      const time = context.currentTime;
      if (deafened) {
        for (const sound of cueSounds) disposeCue(sound);
        for (const sound of markSounds) {
          sound.volume.gain.cancelScheduledValues(time);
          sound.volume.gain.setValueAtTime(0, time);
        }
        for (const peer of peers.values()) {
          if (!peer.audio) continue;
          peer.audio.volume.gain.cancelScheduledValues(time);
          peer.audio.volume.gain.setValueAtTime(0, time);
        }
        return;
      }
      lastUpdate = -Infinity;
      if (spatial) {
        updateSpatial(spatial.listener, spatial.positions);
      } else if (!spatialEnabled) {
        for (const peer of peers.values()) {
          if (!peer.audio) continue;
          peer.audio.volume.gain.setTargetAtTime(1, time, 0.04);
          peer.audio.pan?.pan.setTargetAtTime(0, time, 0.04);
          peer.audio.tone.frequency.setTargetAtTime(11000, time, 0.05);
        }
      }
    }

    function setSpatialEnabled(enabled) {
      spatialEnabled = Boolean(enabled);
      lastUpdate = -Infinity;
      applyDirectAudioModes();
      publish();
    }

    function setDeafened(next) {
      deafened = Boolean(next);
      lastUpdate = -Infinity;
      applyDirectAudioModes();
      publish();
    }

    function setInputDevice(deviceId) {
      const nextId = typeof deviceId === 'string' ? deviceId : '';
      if (nextId === inputDeviceId) return;
      inputDeviceId = nextId;
      if (input && mode !== 'off' && !muted) {
        const prevMode = mode;
        stopInput();
        void setMode(prevMode, { requestMicrophone: true });
      }
    }

    function setOutputDevice(deviceId) {
      const nextId = typeof deviceId === 'string' ? deviceId : '';
      if (nextId === outputDeviceId) return;
      outputDeviceId = nextId;
      if (context && typeof context.setSinkId === 'function') {
        context.setSinkId(outputDeviceId).catch(() => {});
      }
    }

    function close() {
      if (disposed) return;
      disposed = true;
      identity = '';
      for (const sound of cueSounds) disposeCue(sound);
      cueBuffers.clear();
      for (const sound of markSounds) disposeMark(sound);
      for (const peer of peers.values()) dropPeer(peer);
      stopInput();
      mode = 'off';
      muted = false;
      held = false;
      if (context && context.state !== 'closed') context.close().catch(() => {});
      window.removeEventListener('blur', releasePtt);
      window.removeEventListener('pagehide', close);
      publish();
    }

    function releasePtt() { setPtt(false); }
    window.addEventListener('blur', releasePtt);
    window.addEventListener('pagehide', close);

    function updatePeerVolumes() {
      if (!context) return;
      for (const peer of peers.values()) {
        if (peer.audio) peer.audio.userGain.gain.setTargetAtTime(getPeerVolume(peer.id),context.currentTime,0.015);
      }
      for (const sound of markSounds) {
        sound.userGain.gain.setValueAtTime(markVolume(sound.playerId), context.currentTime);
      }
      const cueLevel = sfxScale();
      for (const sound of cueSounds) {
        sound.gain.gain.setTargetAtTime(cueLevel, context.currentTime, 0.015);
      }
    }
    return {
      setNoiseEnabled,
      setSpatialEnabled,
      setDeafened,
      setInputDevice,
      setOutputDevice,
      supportsIPPrivacy: true,
      supportsOutputDevice: typeof Audio === 'function' && typeof Audio.prototype?.setSinkId === 'function',
      setIdentity, setPeers, handleSignal, handlePcm, setForceRelay, setMode, setMuted, setPtt, resumeAudio, playMark, playCue, updateSpatial, updatePeerVolumes, close,
      localLevel: () => {
        const track = streamTrack();
        return track?.enabled && !track.muted ? localMeter?.level() || 0 : 0;
      },
      remoteLevel: (id) => peers.get(id)?.audio?.meter.level() || 0,
    };
  };
}());
