'use strict';

function createSpeechMeter(context) {
  const filter = context.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 140;
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  filter.connect(analyser);
  const buffer = new Float32Array(analyser.fftSize);
  let gateOpen = false;
  return {
    input: filter,
    output: analyser,
    reset() { gateOpen = false; },
    disconnect() { filter.disconnect(); analyser.disconnect(); },
    level() {
      if (context.state !== 'running') return 0;
      analyser.getFloatTimeDomainData(buffer);
      let power = 0;
      for (const sample of buffer) power += sample * sample;
      const rms = Math.sqrt(power / buffer.length);
      gateOpen = rms > (gateOpen ? 0.006 : 0.01);
      return gateOpen ? Math.min(1, Math.log1p((rms - 0.006) * 48) / 2.2) : 0;
    },
  };
}

// The microphone stays local. Only a scalar mouth opening is passed to the rig.
function createMouthInput(button, notify) {
  let stream,
    context,
    meter,
    request = 0;
  function setButton(active, waiting = false) {
    button.setAttribute('aria-pressed', String(active));
    button.textContent = waiting ? '取消麦克风请求' : active ? '关闭麦克风口型' : '麦克风口型';
  }
  function stop() {
    request++;
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== 'closed') context.close().catch(() => {});
    stream = context = meter = null;
    setButton(false);
  }
  button.addEventListener('click', async () => {
    if (context) {
      stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      notify('当前页面没有麦克风权限，可以按住开麦键试口型。');
      return;
    }
    const current = ++request;
    try {
      context = new AudioContext();
      const resumed = context.resume().catch(() => {});
      setButton(false, true);
      const input = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      if (request !== current) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      const source = context.createMediaStreamSource(input);
      meter = createSpeechMeter(context);
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(meter.input);
      meter.output.connect(sink).connect(context.destination);
      for (const track of input.getAudioTracks()) track.addEventListener('ended', stop, { once: true });
      await resumed;
      if (current === request) setButton(true);
    } catch {
      if (current !== request) return;
      stop();
      notify('麦克风未开启，按住开麦键仍可试说话动作。');
    }
  });
  window.addEventListener('pagehide', stop);
  function level() {
    return meter?.level() || 0;
  }
  level.stop = stop;
  return level;
}
