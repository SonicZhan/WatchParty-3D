(function () {
  'use strict';

  const base = new URL('vendor/noise/', document.currentScript.src);
  let binary;

  async function loadBinary() {
    if (!binary) binary = fetch(new URL('rnnoise.wasm', base)).then(response => {
      if (!response.ok) throw new Error('noise model unavailable');
      return response.arrayBuffer();
    }).catch(error => { binary = null; throw error; });
    return binary;
  }

  window.createNoiseSuppressor = async function (microphone) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio || !window.AudioWorkletNode) throw new Error('audio worklet unavailable');
    const context = new Audio({sampleRate:48000});
    let node, source, destination;
    try {
      if (context.sampleRate !== 48000 || !context.audioWorklet) throw new Error('unsupported audio rate');
      const [wasmBinary] = await Promise.all([
        loadBinary(), context.audioWorklet.addModule(new URL('workletProcessor.js', base).href), context.resume(),
      ]);
      if (context.state !== 'running') throw new Error('audio context suspended');
      source = context.createMediaStreamSource(microphone);
      node = new AudioWorkletNode(context, '@sapphi-red/web-noise-suppressor/rnnoise', {
        channelCount:1, channelCountMode:'explicit', numberOfInputs:1, numberOfOutputs:1,
        outputChannelCount:[1], processorOptions:{maxChannels:1,wasmBinary},
      });
      destination = context.createMediaStreamDestination();
      source.connect(node).connect(destination);
      return {stream:destination.stream, node, close() {
        source.disconnect(); node.port.postMessage('destroy'); node.disconnect();
        for (const track of destination.stream.getTracks()) track.stop();
        void context.close();
      }};
    } catch (error) {
      source?.disconnect(); node?.disconnect();
      for (const track of destination?.stream.getTracks() || []) track.stop();
      void context.close();
      throw error;
    }
  };
})();
