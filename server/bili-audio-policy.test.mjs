import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL('../bili-programme.js', import.meta.url), 'utf8');
const turn = () => new Promise(setImmediate);

class Element extends EventTarget {
  constructor(tag, trace) {
    super();
    this.tag = tag;
    this.trace = trace;
    this.style = {};
    this.dataset = {};
    this.paused = true;
    this.videoHeight = 1080;
    this.commands = [];
    this.contentWindow = {
      postMessage: message => {
        this.commands.push(JSON.parse(message.slice('setPlayer-'.length)));
      },
    };
  }

  set muted(value) {
    this._muted = value;
    this.trace.push('official-muted:' + value);
  }
  get muted() { return this._muted; }
  remove() { this.removed = true; }
  removeAttribute() {}
  pause() { this.paused = true; }
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  canPlayType() { return ''; }
  emit(type) { this.dispatchEvent(new Event(type)); }
}

function fixture(initial) {
  const win = new EventTarget();
  const elements = [], commentary = [], trace = [], timers = new Map();
  let snapshot = initial, peer = 0, nextTimer = 0;

  class Hls {
    static Events = {ERROR:'error'};
    static isSupported() { return true; }
    on() {}
    attachMedia() {}
    loadSource() {}
    destroy() {}
  }
  win.Hls = Hls;
  win.createBiliCommentary = hooks => {
    const item = {
      hooks,
      updates: [],
      update(value) {
        this.updates.push(value);
        if (value?.state === 'offline') {
          trace.push('commentary-offline');
          hooks.onBlend(false);
        }
      },
      setVolume() {},
      activate() {},
      close() {},
    };
    commentary.push(item);
    return item;
  };
  const document = {
    createElement(tag) {
      const element = new Element(tag, trace);
      elements.push(element);
      return element;
    },
  };
  const status = {};
  const stage = {append() {}};
  runInNewContext(script, {
    window:win, document, URL, URLSearchParams, AbortController, AbortSignal, Hls,
    async fetch() {
      const value = snapshot;
      if (value instanceof Error) throw value;
      if (value === 'pending') return new Promise(() => {});
      const result = await value;
      return {ok:true, json:async () => result};
    },
    setTimeout(fn, delay) {
      const id = ++nextTimer;
      timers.set(id, {fn, delay});
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  const api = win.createBiliProgramme({
    stage, status, announce() {}, confirmSound() {}, volume:() => 0.6,
  });
  const find = tag => elements.findLast(element => element.tag === tag && !element.removed);
  return {
    api, find, commentary, trace,
    runTimerWithin(limit) {
      const entry = [...timers].find(([, timer]) => timer.delay <= limit);
      assert.ok(entry, 'expected an acquisition timer');
      timers.delete(entry[0]);
      entry[1].fn();
    },
    setSnapshot(value) { snapshot = value; },
    async status(value) {
      snapshot = value;
      api.setPeer('peer-' + ++peer);
      await turn();
    },
    async poll(value) {
      snapshot = value;
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === 2500 || timer.delay === 12000);
      assert.ok(entry, 'status poll is scheduled');
      timers.delete(entry[0]);
      await entry[1].fn();
      await turn();
    },
    pending() {
      snapshot = 'pending';
      api.setPeer('peer-' + ++peer);
    },
    playingFrame(playurl) {
      const frame = find('iframe');
      const event = new Event('message');
      Object.assign(event, {
        origin:'https://www.bilibili.com',
        source:frame.contentWindow,
        data:'playerOperation-' + JSON.stringify({type:'playing', value:playurl ? {playurl} : {}}),
      });
      win.dispatchEvent(event);
    },
    lastFrameVolume() {
      return find('iframe')?.commands.filter(command => command.type === 'changeVolume').at(-1)?.value.volume;
    },
    direct() {
      this.playingFrame('https://fixture.invalid/live.m3u8');
      const video = find('video');
      video.emit('playing');
      return video;
    },
  };
}

test('native iframe is silent while room commentary status is unknown', () => {
  const f = fixture('pending');
  try {
    assert.equal(new URL(f.find('iframe').src).searchParams.get('mute'), '1', 'initial native iframe starts muted');
    f.pending();
    f.find('iframe').emit('load');
    assert.equal(f.lastFrameVolume(), 0);
  } finally {
    f.api.close();
  }
});

test('a room viewer can obtain a missing media address promptly while the native player stays available', t => {
  const f = fixture('pending');
  t.after(() => f.api.close());
  f.pending();
  f.playingFrame();
  const frame = f.find('iframe');
  f.runTimerWithin(1500);
  assert.deepEqual(frame.commands.at(-1), {type:'play', value:false});
  f.runTimerWithin(400);
  assert.deepEqual(frame.commands.at(-1), {type:'play', value:true});
  assert.equal(f.find('iframe'), frame);
});

test('official direct audio remains muted through online, alignment, errors and reconnection; only offline unmutes', async () => {
  const f = fixture({state:'live', online:true});
  try {
    await f.status({state:'live', online:true});
    const video = f.direct();
    assert.equal(video.muted, true, 'live before alignment must not play official audio');
    const controller = f.commentary.at(-1);
    controller.hooks.onState('synced');
    controller.hooks.onBlend(true);
    assert.equal(video.muted, true, 'synced: only commentator audio is audible');
    controller.hooks.onState('waiting');
    controller.hooks.onBlend(false);
    assert.equal(video.muted, true, 'waiting after sync must remain silent');
    await f.status({state:'aligning', online:true});
    assert.equal(video.muted, true, 'realignment must remain silent');
    await f.status(new Error('status unavailable'));
    assert.equal(video.muted, true, 'failed status lookup must remain silent');
    f.pending();
    assert.equal(video.muted, true, 'reconnection before status must remain silent');
    f.trace.length = 0;
    await f.status({state:'offline', online:false});
    assert.equal(video.muted, false, 'confirmed offline restores official audio');
    assert.ok(f.trace.indexOf('commentary-offline') >= 0 &&
      f.trace.indexOf('commentary-offline') < f.trace.lastIndexOf('official-muted:false'),
    'commentary is released before the official source is unmuted');
  } finally {
    f.api.close();
  }
});

test('a failed poll for the same peer keeps official audio muted until a later offline poll', async () => {
  const f = fixture({state:'live', online:true});
  try {
    await f.status({state:'live', online:true});
    const video = f.direct();
    assert.equal(video.muted, true);
    await f.poll(new Error('temporary network failure'));
    assert.equal(video.muted, true, 'same peer status error must not restore official audio');
    await f.poll({state:'waiting', online:true});
    assert.equal(video.muted, true, 'same peer waiting state must stay muted');
    await f.poll({state:'offline', online:false});
    assert.equal(video.muted, false, 'confirmed offline from same peer restores official audio');
  } finally {
    f.api.close();
  }
});

test('a late offline response from a previous session cannot unmute the reconnected peer', async () => {
  let resolveOld;
  const oldResponse = new Promise(resolve => { resolveOld = resolve; });
  const f = fixture(oldResponse);
  try {
    f.api.setPeer('same-peer');
    f.api.setPeer(null);
    f.setSnapshot({state:'live', online:true});
    f.api.setPeer('same-peer');
    await turn();
    const video = f.direct();
    const controller = f.commentary.at(-1);
    assert.equal(video.muted, true);
    resolveOld({state:'offline', online:false});
    await turn();
    assert.equal(video.muted, true, 'stale offline response must not unmute official audio');
    assert.equal(controller.updates.some(status => status?.state === 'offline'), false,
      'stale offline response must not reach the new commentary session');
  } finally {
    f.api.close();
  }
});

test('fallback to native iframe does not restore official audio while commentary is online', async () => {
  const f = fixture({state:'live', online:true});
  try {
    await f.status({state:'live', online:true});
    const video = f.direct();
    video.emit('error');
    const native = f.find('iframe');
    assert.ok(native, 'native iframe restored');
    native.emit('load');
    assert.equal(f.lastFrameVolume(), 0, 'native fallback stays muted until confirmed offline');
    await f.status({state:'offline', online:false});
    assert.equal(f.lastFrameVolume(), 60, 'offline restores native player volume');
  } finally {
    f.api.close();
  }
});
