import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL('../voice.js', import.meta.url), 'utf8');

function harness(options = {}, mediaDevices) {
  const buffers = [];
  const connections = [];
  let context;
  let rtc;
  let capture;
  let volume = 0.7;
  let occlusion = 0;
  function parameter(value = 0) {
    return {
      value, automation: 'initial',
      cancelScheduledValues() {},
      setValueAtTime(next) { this.value = next; this.automation = 'exact'; },
      setTargetAtTime(next) { this.value = next; this.automation = 'target'; },
    };
  }
  function node(params = {}) {
    return {
      ...params, outputs: [],
      connect(output) { this.outputs.push(output); connections.push([this, output]); return output; },
      disconnect() { this.outputs.length = 0; },
    };
  }
  class AudioContext {
    constructor() { context = this; }
    audioWorklet = { async addModule() {} };
    state = 'suspended';
    currentTime = 0;
    destination = node();
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    addEventListener() {}
    createGain() { return node({gain: parameter(1)}); }
    createBiquadFilter() { return node({frequency: parameter()}); }
    createStereoPanner() { return node({pan: parameter()}); }
    createMediaStreamSource() { return node({rtc: true}); }
    createBuffer(channels, samples) { return {getChannelData: () => new Float32Array(samples)}; }
    createBufferSource() {
      const clip = node({
        start() { this.started = true; },
        stop() { this.started = false; },
      });
      buffers.push(clip);
      return clip;
    }
    decodeAudioData(bytes) { return Promise.resolve(bytes); }
  }
  class RTCPeerConnection {
    constructor() { rtc = this; }
    sender = {track: null, async replaceTrack(track) { this.track = track; }};
    getTransceivers() { return [{receiver: {track: {kind: 'audio'}}, sender: this.sender}]; }
    addTransceiver() {}
    close() {}
  }
  class AudioWorkletNode {
    constructor() {
      capture = node({port: {postMessage() {}, close() {}}});
      return capture;
    }
  }
  const window = {AudioContext, AudioWorkletNode, RTCPeerConnection, addEventListener() {}, removeEventListener() {}};
  runInNewContext(script, {
    window, AudioWorkletNode, RTCPeerConnection, ArrayBuffer, Map, URL, performance, setTimeout, clearTimeout,
    navigator: {userActivation: {isActive: true}, mediaDevices},
    MediaStream: class {},
    document: {
      currentScript: {src: 'https://room.example/voice.js'},
      createElement: () => ({play: async () => {}, pause() {}}),
    },
    fetch: async url => {
      assert.equal(url.href, 'https://room.example/assets/audio/codex-complete.wav');
      return {ok: true, arrayBuffer: async () => new ArrayBuffer(5)};
    },
    createSpeechMeter: () => ({input: node(), output: node(), reset() {}, disconnect() {}}),
  });
  return {
    voice: window.createRoomVoice({sendFallback() {}, getPeerVolume: () => volume, occlusion: () => occlusion, ...options}),
    buffers, connections,
    get rtc() { return rtc; },
    emitPcm() { capture.port.onmessage({ data: new ArrayBuffer(1280) }); },
    advance() { context.currentTime += 0.2; },
    setVolume(value) { volume = value; },
    setOcclusion(value) { occlusion = value; },
  };
}

const at = (x, z = 0) => ({x, y: 1, z});

test('relay sampler stays available on pause and terminates when its microphone is released', () => {
  const source = readFileSync(new URL('../voice-worklet.js', import.meta.url), 'utf8');
  let sampler;
  runInNewContext(source, {
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor(name, Processor) { sampler = new Processor(); },
  });
  sampler.port.onmessage({data: false});
  assert.equal(sampler.process([]), true);
  sampler.port.onmessage({data: null});
  assert.equal(sampler.process([]), false);
});

test('open mute releases capture and discards late permission results without silencing playback', async () => {
  let state;
  const requests = [];
  const room = harness({onStatus: next => { state = next; }}, {
    getUserMedia: () => new Promise(resolve => requests.push(resolve)),
  });
  const {voice} = room;
  function grant(index) {
    const track = {readyState: 'live', addEventListener() {}, stop() { this.readyState = 'ended'; }};
    requests[index]({getTracks: () => [track], getAudioTracks: () => [track]});
    return track;
  }
  try {
    voice.setIdentity('local');
    voice.setPeers(['peer']);
    const sender = room.rtc.sender;
    const first = voice.setMode('open');
    await voice.setMuted(true);
    const second = voice.setMuted(false);
    const live = grant(1);
    assert.equal(await second, true);
    const stale = grant(0);
    assert.equal(await first, false);
    assert.equal(stale.readyState, 'ended');
    assert.equal(state.transmitting, true);
    assert.equal(sender.track, live);
    await voice.setMuted(true);
    assert.equal(sender.track, null);
    assert.equal(live.readyState, 'ended');
    assert.equal(state.mode, 'open');
    assert.equal(state.muted, true);
    assert.equal(state.active, false);
    assert.equal(state.listening, true);
    assert.equal(voice.localLevel(), 0);
    await voice.setMode('ptt');
    assert.equal(requests.length, 2);
    assert.equal(state.muted, false);
    assert.equal(state.transmitting, false);
    const firstPress = voice.setPtt(true);
    voice.setPtt(false);
    grant(2);
    await firstPress;
    assert.equal(state.transmitting, false);
    voice.setPtt(true);
    assert.equal(state.transmitting, true);
  } finally {
    voice.close();
  }
});

test('admission requests the mic before identity and reuses a silent track for push-to-talk', async () => {
  const requests = [];
  let state;
  const {voice} = harness({onStatus: value => { state = value; }}, {
    getUserMedia: () => new Promise(resolve => requests.push(resolve)),
  });
  const grant = index => {
    const track = {readyState: 'live', enabled: true, addEventListener() {}, stop() { this.readyState = 'ended'; }};
    requests[index]({getTracks: () => [track], getAudioTracks: () => [track]});
    return track;
  };
  try {
    const skipped = voice.setMode('ptt', {requestMicrophone: true});
    assert.equal(state.pending, true);
    await voice.setMode('off');
    const discarded = grant(0);
    assert.equal(await skipped, false);
    assert.equal(discarded.readyState, 'ended');

    const admitted = voice.setMode('ptt', {requestMicrophone: true});
    const track = grant(1);
    assert.equal(await admitted, true);
    assert.equal(track.enabled, false);
    voice.setIdentity('self');
    assert.equal(track.enabled, false);
    voice.setPtt(true);
    assert.equal(track.enabled, true);
    voice.setPtt(false);
    assert.equal(track.enabled, false);
    assert.equal(requests.length, 2);
  } finally { voice.close(); }
});

test('a mark starts once with voice off, tracks the listener and disconnects on completion', async () => {
  const {voice, buffers, advance} = harness();
  try {
    voice.updateSpatial(at(24));
    assert.equal(await voice.playMark(at(0)), false);
    assert.equal(buffers.length, 0);
    voice.updateSpatial(at(0));
    assert.equal(await voice.playMark(at(2)), true);
    assert.equal(buffers.length, 1);
    const [clip] = buffers;
    const [volume] = clip.outputs;
    const [userGain] = volume.outputs;
    const [pan] = userGain.outputs;
    assert.equal(userGain.gain.value, 1);
    const near = volume.gain.value;
    assert.ok(near > 0 && pan.pan.value < 0);
    advance();
    voice.updateSpatial(at(18));
    assert.ok(volume.gain.value > 0 && volume.gain.value < near && pan.pan.value > 0);
    advance();
    voice.updateSpatial(at(25));
    assert.equal(volume.gain.value, 0);
    assert.equal(volume.gain.automation, 'exact');
    clip.onended();
    assert.deepEqual(clip.outputs, []);
    assert.deepEqual(volume.outputs, []);
    assert.deepEqual(userGain.outputs, []);
    assert.deepEqual(pan.outputs, []);
  } finally {
    voice.close();
  }
});

test('live mark playback respects the sender slider while self marks bypass it', async () => {
  const {voice, buffers, setVolume} = harness();
  try {
    voice.setIdentity('self');
    await voice.setMode('off');
    voice.updateSpatial(at(0));
    setVolume(0);
    assert.equal(await voice.playMark(at(2), at(0), 'peer'), true);
    const remoteDistance = buffers[0].outputs[0];
    const remoteVolume = remoteDistance.outputs[0].gain;
    assert.ok(remoteDistance.gain.value > 0);
    assert.equal(remoteVolume.value, 0);
    assert.equal(await voice.playMark(at(2), at(0), 'self'), true);
    const selfVolume = buffers[1].outputs[0].outputs[0].gain;
    assert.equal(selfVolume.value, 1);
    setVolume(0.35);
    voice.updatePeerVolumes();
    assert.equal(remoteVolume.value, 0.35);
    assert.equal(selfVolume.value, 1);
    setVolume(0);
    voice.updatePeerVolumes();
    assert.equal(remoteVolume.value, 0);
    assert.equal(remoteVolume.automation, 'exact');
  } finally {
    voice.close();
  }
});

test('RTC and queued PCM share an exact distance mute while peer volume and occlusion stay separate', async () => {
  const rig = harness();
  const {voice, buffers, connections, advance} = rig;
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  try {
    voice.setIdentity('self');
    voice.setPeers([id]);
    voice.updateSpatial(at(0), new Map([[id, at(2)]]));
    await voice.resumeAudio();
    rig.rtc.ontrack({track: {kind: 'audio', addEventListener() {}}});
    voice.setForceRelay(true);
    const packet = new ArrayBuffer(36 + 1280);
    new Uint8Array(packet).set(Buffer.from(id, 'ascii'));
    voice.handlePcm(packet);
    assert.equal(buffers.length, 1);
    const rtcSource = connections.find(([source]) => source.rtc)[0];
    const [direct] = rtcSource.outputs;
    const [pcm] = buffers[0].outputs;
    const [tone] = direct.outputs;
    assert.equal(pcm.outputs[0], tone);
    const [distance] = tone.outputs;
    const [user] = distance.outputs;
    const unobstructed = distance.gain.value;
    assert.ok(unobstructed > 0);
    assert.equal(user.gain.value, 0.7);

    rig.setOcclusion(0.5);
    rig.setVolume(0.4);
    voice.updatePeerVolumes();
    advance();
    voice.updateSpatial(at(0), {[id]: at(2)});
    assert.ok(distance.gain.value < unobstructed && tone.frequency.value < 11000);
    assert.equal(user.gain.value, 0.4);
    advance();
    voice.updateSpatial(at(0), {[id]: at(23)});
    assert.equal(distance.gain.value, 0);
    assert.equal(distance.gain.automation, 'exact');
    rig.setOcclusion(0);
    advance();
    voice.updateSpatial(at(0), {[id]: at(2)});
    assert.equal(distance.gain.value, unobstructed);
    advance();
    voice.updateSpatial(at(0), {});
    assert.equal(distance.gain.value, 0);
  } finally {
    voice.close();
  }
});

test('PCM is uploaded once when advertised and reverts to directed frames after reconnect', async () => {
  const sent = [];
  const track = {readyState:'live',enabled:true,addEventListener(){},stop(){this.readyState='ended';}};
  const rig = harness({sendPcm: id => sent.push(id)}, {
    getUserMedia: async () => ({getTracks:()=>[track],getAudioTracks:()=>[track]}),
  });
  const {voice} = rig;
  const shared = '*'.repeat(36);
  const ids = Array.from({length:13},(_,i)=>String(i).padStart(36,'0'));
  try {
    for (const destination of [shared, undefined]) {
      voice.setIdentity('self', [], destination);
      voice.setPeers(ids, new Set(['self']));
      assert.ok(await voice.setMode('open'));
      await new Promise(setImmediate);
      rig.emitPcm();
      assert.deepEqual(sent, []);
      for(const from of ids) await voice.handleSignal({from,enabled:true});
      rig.emitPcm();
      assert.deepEqual(sent.splice(0), destination ? [shared] : ids);
      for(const from of ids) await voice.handleSignal({from,enabled:false});
      rig.emitPcm();
      assert.deepEqual(sent, []);
      voice.setIdentity('');
    }
  } finally { voice.close(); }
});

test('private pairs subscribe to PCM without constructing RTC in either join order', async () => {
  for (const privateId of ['self', 'peer']) {
    const subscriptions = [];
    const signals = [];
    const room = harness({sendFallback: m => subscriptions.push(m), sendSignal: m => signals.push(m)});
    try {
      const {voice} = room;
      assert.equal(voice.supportsIPPrivacy, true);
      if (privateId === 'self') voice.setIdentity('self');
      voice.setPeers(['peer'], new Set([privateId]));
      voice.setIdentity('self');
      voice.setForceRelay(false);
      await voice.handleSignal({from: 'peer', description: {type: 'offer'}});
      await voice.handleSignal({from: 'peer', candidate: {}});
      assert.equal(room.rtc, undefined);
      assert.deepEqual(signals, []);
      assert.deepEqual(subscriptions.map(m => [m.to, m.enabled]), [['peer', true]]);
    } finally {
      room.voice.close();
    }
  }
});

test('KOOK-mode spatial toggle, deafen mute, and microphone deviceId constraint', async () => {
  const seenConstraints = [];
  let state;
  const rig = harness({onStatus: next => { state = next; }}, {
    getUserMedia: async constraints => {
      seenConstraints.push(constraints);
      const track = {readyState: 'live', enabled: true, addEventListener() {}, stop() { this.readyState = 'ended'; }};
      return {getTracks: () => [track], getAudioTracks: () => [track]};
    },
  });
  const {voice, connections, advance} = rig;
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  try {
    voice.setIdentity('self');
    voice.setPeers([id]);
    await voice.resumeAudio();
    rig.rtc.ontrack({track: {kind: 'audio', addEventListener() {}}});
    const rtcSource = connections.find(([source]) => source.rtc)[0];
    const [direct] = rtcSource.outputs;
    const [tone] = direct.outputs;
    const [distance] = tone.outputs;
    const [userGain] = distance.outputs;
    const [pan] = userGain.outputs;

    // Spatial enabled respects distance attenuation & occlusion
    rig.setOcclusion(0.6);
    voice.updateSpatial(at(0), new Map([[id, at(8)]]));
    const spatialGain = distance.gain.value;
    assert.ok(spatialGain > 0 && spatialGain < 0.8);
    assert.ok(tone.frequency.value < 11000);

    // Disable spatial audio (KOOK clear mode): uniform gain=1, pan=0, tone=11000
    advance();
    voice.setSpatialEnabled(false);
    assert.equal(state.spatialEnabled, false);
    assert.equal(distance.gain.value, 1);
    assert.equal(pan.pan.value, 0);
    assert.equal(tone.frequency.value, 11000);

    // Deafen mutes output completely and disables mark sound playback
    advance();
    voice.setDeafened(true);
    assert.equal(state.deafened, true);
    assert.equal(distance.gain.value, 0);
    assert.equal(distance.gain.automation, 'exact');
    assert.equal(await voice.playMark(at(1), at(0), id), false);

    // Un-deafen restores clear KOOK audio
    advance();
    voice.setDeafened(false);
    assert.equal(state.deafened, false);
    assert.equal(distance.gain.value, 1);

    // Input device selection flows to getUserMedia constraints
    voice.setInputDevice('mic-usb-1');
    assert.equal(await voice.setMode('open'), true);
    assert.equal(seenConstraints[0].audio.deviceId?.ideal, 'mic-usb-1');
  } finally {
    voice.close();
  }
});

test('local KOOK cue sounds route only to destination, cache buffers, respect deafen, and clean up', async () => {
  const buffers = [];
  const fetched = [];
  let context;
  function parameter(value = 0) {
    return {
      value,
      cancelScheduledValues() {},
      setValueAtTime(next) { this.value = next; },
      setTargetAtTime(next) { this.value = next; },
    };
  }
  function node(params = {}) {
    return {
      ...params,
      outputs: [],
      connect(output) { this.outputs.push(output); return output; },
      disconnect() { this.outputs.length = 0; },
    };
  }
  class AudioContext {
    constructor() { context = this; }
    state = 'running';
    currentTime = 0;
    destination = node();
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    addEventListener() {}
    createGain() { return node({ gain: parameter(1) }); }
    createBiquadFilter() { return node({ frequency: parameter() }); }
    createStereoPanner() { return node({ pan: parameter() }); }
    createMediaStreamSource() { return node(); }
    createBuffer(channels, samples) { return { getChannelData: () => new Float32Array(samples) }; }
    createBufferSource() {
      const clip = node({
        start() { this.started = true; },
        stop() { this.started = false; },
      });
      buffers.push(clip);
      return clip;
    }
    decodeAudioData(bytes) { return Promise.resolve({ bytes }); }
  }
  class RTCPeerConnection {
    getTransceivers() { return []; }
    close() {}
  }
  const window = { AudioContext, RTCPeerConnection, addEventListener() {}, removeEventListener() {} };
  runInNewContext(script, {
    window, RTCPeerConnection, ArrayBuffer, Map, Set, URL, performance, setTimeout, clearTimeout,
    navigator: { userActivation: { isActive: true } },
    MediaStream: class {},
    document: {
      currentScript: { src: 'https://room.example/voice.js' },
      createElement: () => ({ play: async () => {}, pause() {} }),
    },
    fetch: async url => {
      fetched.push(url.href);
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    },
    createSpeechMeter: () => ({ input: node(), output: node(), reset() {}, disconnect() {} }),
  });

  let sfxVolume = 1;
  const voice = window.createRoomVoice({ sendFallback() {}, getSfxVolume: () => sfxVolume });
  try {
    voice.setIdentity('local');
    const cues = [
      ['mic-on', 'https://room.example/assets/audio/kook-mic-on.mp3'],
      ['mic-off', 'https://room.example/assets/audio/kook-mic-off.mp3'],
      ['ptt-start', 'https://room.example/assets/audio/kook-ptt-start.mp3'],
      ['ptt-end', 'https://room.example/assets/audio/kook-ptt-end.mp3'],
      ['join', 'https://room.example/assets/audio/kook-user-join.mp3'],
    ];
    for (const [name, expectedUrl] of cues) {
      assert.equal(await voice.playCue(name), true);
      assert.equal(fetched.at(-1), expectedUrl);
      const clip = buffers.at(-1);
      assert.equal(clip.started, true);
      const [gain] = clip.outputs;
      assert.equal(gain.gain.value, 1);
      assert.equal(gain.outputs[0], context.destination);
      clip.onended();
      assert.deepEqual(clip.outputs, []);
      assert.deepEqual(gain.outputs, []);
    }

    // Second play reuses cached decoded buffer without another fetch
    const countBeforeRepeat = fetched.length;
    assert.equal(await voice.playCue('mic-on'), true);
    assert.equal(fetched.length, countBeforeRepeat);
    assert.equal(await voice.playCue('unknown-cue'), false);

    // Custom sfxVolume scales cue gain, updates active cue gain, and scales mark sound
    sfxVolume = 0.1;
    voice.updatePeerVolumes();
    assert.equal(buffers.at(-1).outputs[0].gain.value, 0.1);
    assert.equal(await voice.playCue('mic-off'), true);
    assert.equal(buffers.at(-1).outputs[0].gain.value, 0.1);

    voice.updateSpatial({ x: 0, y: 1, z: 0 });
    assert.equal(await voice.playMark({ x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, 'local'), true);
    assert.equal(buffers.at(-1).outputs[0].outputs[0].gain.value, 0.1);

    // sfxVolume = 0 suppresses both cues and marks
    sfxVolume = 0;
    assert.equal(await voice.playCue('join'), false);
    assert.equal(await voice.playMark({ x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, 'local'), false);
    sfxVolume = 0.1;

    // Deafen disposes active cue and blocks new cues until un-deafened
    const activeClip = buffers.find(clip => clip.started);
    voice.setDeafened(true);
    assert.equal(activeClip.started, false);
    assert.deepEqual(activeClip.outputs, []);
    assert.equal(await voice.playCue('join'), false);

    voice.setDeafened(false);
    assert.equal(await voice.playCue('join'), true);
  } finally {
    voice.close();
  }
  assert.equal(buffers.at(-1).started, false);
  assert.deepEqual(buffers.at(-1).outputs, []);
});

test('playCue falls back to synthesized Web Audio cues on 404 and caches misses', async () => {
  const oscillators = [];
  const fetched = [];
  let context;
  function parameter(value = 0) {
    return {
      value,
      cancelScheduledValues() {},
      setValueAtTime(next) { this.value = next; },
      setTargetAtTime(next) { this.value = next; },
      exponentialRampToValueAtTime(next) { this.value = next; },
    };
  }
  function node(params = {}) {
    return {
      ...params,
      outputs: [],
      connect(output) { this.outputs.push(output); return output; },
      disconnect() { this.outputs.length = 0; },
    };
  }
  class AudioContext {
    constructor() { context = this; }
    state = 'running';
    currentTime = 0;
    destination = node();
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    addEventListener() {}
    createGain() { return node({ gain: parameter(1) }); }
    createBiquadFilter() { return node({ frequency: parameter() }); }
    createStereoPanner() { return node({ pan: parameter() }); }
    createMediaStreamSource() { return node(); }
    createOscillator() {
      const osc = node({
        frequency: parameter(440),
        start() { this.started = true; },
        stop(when) { if (when === undefined || when <= context.currentTime) this.started = false; else this.stopAt = when; },
      });
      oscillators.push(osc);
      return osc;
    }
    createBuffer(channels, samples) { return { getChannelData: () => new Float32Array(samples) }; }
    createBufferSource() { return node({ start() {}, stop() {} }); }
    decodeAudioData(bytes) { return Promise.resolve({ bytes }); }
  }
  class RTCPeerConnection {
    getTransceivers() { return []; }
    close() {}
  }
  const window = { AudioContext, RTCPeerConnection, addEventListener() {}, removeEventListener() {} };
  runInNewContext(script, {
    window, RTCPeerConnection, ArrayBuffer, Map, Set, URL, performance, setTimeout, clearTimeout,
    navigator: { userActivation: { isActive: true } },
    MediaStream: class {},
    document: {
      currentScript: { src: 'https://room.example/voice.js' },
      createElement: () => ({ play: async () => {}, pause() {} }),
    },
    fetch: async url => {
      fetched.push(url.href);
      return { ok: false, status: 404 };
    },
    createSpeechMeter: () => ({ input: node(), output: node(), reset() {}, disconnect() {} }),
  });

  let sfxVolume = 0.25;
  const cueFetches = () => fetched.filter(url => url.includes('kook-'));
  const voice = window.createRoomVoice({ sendFallback() {}, getSfxVolume: () => sfxVolume });
  try {
    voice.setIdentity('local');
    assert.equal(await voice.playCue('join'), true);
    assert.equal(cueFetches().length, 1);
    assert.equal(oscillators.length, 3);
    for (const osc of oscillators) {
      assert.equal(osc.started, true);
      assert.equal(osc.outputs[0].outputs[0], context.destination);
      osc.onended();
      assert.deepEqual(osc.outputs, []);
    }

    // 404 miss is cached: repeating 'join' does not trigger a second fetch
    assert.equal(await voice.playCue('join'), true);
    assert.equal(cueFetches().length, 1);

    // Deafen disposes active synthesized cues and blocks new ones
    voice.setDeafened(true);
    assert.equal(oscillators.at(-1).started, false);
    assert.deepEqual(oscillators.at(-1).outputs, []);
    assert.equal(await voice.playCue('mic-on'), false);

    voice.setDeafened(false);
    assert.equal(await voice.playCue('mic-on'), true);
  } finally {
    voice.close();
  }
  assert.equal(oscillators.at(-1).started, false);
  assert.deepEqual(oscillators.at(-1).outputs, []);
});
