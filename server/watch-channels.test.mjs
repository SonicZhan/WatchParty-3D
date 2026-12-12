import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

test('the room channel drives direct playback without tab capture and stale player messages cannot switch channels', () => {
  const html = readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const script = readFileSync(new URL('../watch-controls.js',import.meta.url),'utf8');
  const controls = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,new EventTarget()]));
  const location = new URL('https://cinema.test/r/test/');
  const window = new EventTarget();
  window.cinemaRoomChannel = 'huya';
  let loads=0, src;
  const frame = {dataset:{src:'huya-source.html'},contentWindow:{postMessage(){}},addEventListener(){},
    get src(){return src;},set src(value){loads++;src=value;}};
  const create = runInNewContext(script+'\ncreateWatchControls',{
    window,location,URL,document:{getElementById:id=>controls.get(id),baseURI:location.href},setTimeout:()=>{}
  });
  create({selfId:'spectator'},frame);
  const current = () => new URL(frame.src).searchParams.get('lang');
  const change = channel => window.dispatchEvent(Object.assign(new Event('cinema-room-channel'),{detail:{channel}}));
  assert.equal(current(),'huya');
  assert.equal(controls.has('sync-publish'),false);
  change('huya');
  assert.equal(loads,1);
  change('en');
  assert.equal(current(),'en');
  assert.equal(new URL(src).searchParams.get('roomChannel'),'1');
  window.dispatchEvent(Object.assign(new Event('message'),{source:frame.contentWindow,origin:location.origin,
    data:{type:'cinema-source',provider:'zh',label:'过期的频道信息',reason:'playlist-timeout'}}));
  assert.equal(controls.get('station-name').textContent,'PGL 英语赛事台');
  assert.equal(current(),'en');
  change('unknown');
  assert.equal(loads,2);
  change('zh');
  assert.equal(current(),'zh');
  change('zh-official');
  assert.equal(current(),'zh-official');
  change('bili1883358196');
  assert.equal(current(),'bili1883358196');
  assert.equal(new URL(src).searchParams.get('roomChannel'),'1');
});

test('room-client applyRoomChannel accepts zh-official (C2) and huya-source rejects dangerous URLs (C1)', () => {
  const clientCode = readFileSync(new URL('../room-client.js', import.meta.url), 'utf8');
  assert.match(clientCode, /\['zh','zh-official','en','huya','bili1883358196','custom'\]\.includes\(channel\)/);

  const huyaSourceCode = readFileSync(new URL('../huya-source.js', import.meta.url), 'utf8');
  const createEl = tag => ({
    tagName: tag.toUpperCase(),
    style: {},
    addEventListener() {},
    remove() {},
    pause() {},
    load() {},
    removeAttribute() {},
    canPlayType() { return ''; },
    play: async () => {},
  });
  const stageEl = {
    style: {},
    children: [],
    append(node) { this.children.push(node); },
    replaceChildren() { this.children = []; },
  };
  const statusEl = { textContent: '' };
  const byId = { player: stageEl, status: statusEl };

  for (const [customType, badUrl] of [
    ['iframe', 'javascript://localhost/%0aalert(document.domain)'],
    ['iframe', 'data://localhost/text/html,<script>alert(1)</script>'],
    ['iframe', 'http://evil.example/embed'],
    ['iframe', 'https://user:pass@example.com/embed'],
    ['hls', 'javascript://localhost/%0aalert(1)'],
    ['flv', 'http://evil.example/live.flv'],
  ]) {
    stageEl.children = [];
    statusEl.textContent = '';
    const windowObj = {
      addEventListener() {},
      removeEventListener() {},
      location: new URL('https://cinema.test/huya-source.html?lang=custom&customType=' + customType + '&customUrl=' + encodeURIComponent(badUrl)),
      screen: { width: 1920, height: 1080 },
      devicePixelRatio: 1,
      innerWidth: 1920,
      innerHeight: 1080,
      parent: null,
    };
    windowObj.parent = windowObj;
    runInNewContext(huyaSourceCode, {
      window: windowObj,
      parent: windowObj,
      location: windowObj.location,
      screen: windowObj.screen,
      devicePixelRatio: 1,
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener() {},
      document: {
        referrer: 'not-a-valid-url',
        getElementById: id => byId[id],
        createElement: createEl,
      },
      URL,
      URLSearchParams,
      AbortController,
      navigator: {},
      setTimeout,
      clearTimeout,
    });
    assert.equal(stageEl.children.length, 0, `${customType} should reject ${badUrl}`);
    assert.equal(statusEl.textContent, '自定义直播链接无效');
  }
});

test('default live stream volume and SFX volume are 10% across UI, players, and settings v5 migration', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<input id="settings-match-volume"[^>]*\bvalue="10"/);
  assert.match(html, /<output[^>]*id="settings-match-value">10%<\/output>/);
  assert.match(html, /<input id="settings-sfx-volume"[^>]*\bvalue="10"/);
  assert.match(html, /<output[^>]*id="settings-sfx-value">10%<\/output>/);

  // watch-controls.js fallback without window.cinemaSettings
  const controlsScript = readFileSync(new URL('../watch-controls.js', import.meta.url), 'utf8');
  const controls = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new EventTarget()]));
  const wcLocation = new URL('https://cinema.test/r/test/');
  const wcWindow = new EventTarget();
  const posted = [];
  const syncedVideo = { dataset: {}, volume: 1, muted: false, hidden: true, pause() {}, removeAttribute() {} };
  const frame = {
    dataset: { src: 'huya-source.html' },
    contentWindow: { postMessage(data) { posted.push(data); } },
    addEventListener() {},
    src: '',
  };
  const createControls = runInNewContext(controlsScript + '\ncreateWatchControls', {
    window: wcWindow,
    location: wcLocation,
    URL,
    document: { getElementById: id => controls.get(id), baseURI: wcLocation.href },
    setTimeout: () => {},
  });
  createControls({ selfId: 'spectator' }, frame, null, syncedVideo);
  wcWindow.dispatchEvent(Object.assign(new Event('message'), {
    source: frame.contentWindow,
    origin: wcLocation.origin,
    data: { type: 'cinema-ready' },
  }));
  assert.equal(posted.find(m => m.type === 'cinema-volume')?.value, 10);
  assert.equal(syncedVideo.volume, 0.1);

  // watch-sync.js initial <video> volume
  const syncScript = readFileSync(new URL('../watch-sync.js', import.meta.url), 'utf8');
  const createdVideos = [];
  const syncWindow = {};
  runInNewContext(syncScript, {
    window: syncWindow,
    document: {
      createElement(tag) {
        const el = { tagName: tag.toUpperCase(), muted: false, volume: 1, playsInline: false, preload: '' };
        createdVideos.push(el);
        return el;
      },
    },
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
  });
  syncWindow.createWatchSync();
  assert.equal(createdVideos.length, 1);
  assert.equal(createdVideos[0].volume, 0.1);

  // huya-source.js embedded fallback without parent.cinemaSettings
  const huyaSourceCode = readFileSync(new URL('../huya-source.js', import.meta.url), 'utf8');
  let huyaOpts = null;
  const hsListeners = new Map();
  const hsWindow = {
    addEventListener(type, fn) {
      if (!hsListeners.has(type)) hsListeners.set(type, []);
      hsListeners.get(type).push(fn);
    },
    removeEventListener() {},
    location: new URL('https://cinema.test/huya-source.html?lang=huya&roomChannel=1'),
    screen: { width: 1920, height: 1080 },
    devicePixelRatio: 1,
    innerWidth: 1920,
    innerHeight: 1080,
    navigator: {},
    createHuyaProgramme(opts) {
      huyaOpts = opts;
      return { applyVolume() {}, activate() {}, close() {} };
    },
    parent: null,
  };
  const hsParent = {
    location: new URL('https://cinema.test/r/test/'),
    navigator: {},
    postMessage() {},
  };
  hsWindow.parent = hsParent;
  runInNewContext(huyaSourceCode, {
    window: hsWindow,
    parent: hsParent,
    location: hsWindow.location,
    screen: hsWindow.screen,
    devicePixelRatio: 1,
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener: hsWindow.addEventListener,
    document: {
      referrer: 'https://cinema.test/r/test/',
      getElementById: id => ({ player: { style: {} }, status: { textContent: '' } }[id]),
      createElement: () => ({ style: {} }),
    },
    URL,
    URLSearchParams,
    AbortController,
    navigator: {},
    setTimeout,
    clearTimeout,
  });
  assert.ok(huyaOpts);
  assert.equal(huyaOpts.volume(), 0);
  for (const fn of hsListeners.get('message') || []) {
    fn({ source: hsParent, origin: hsWindow.location.origin, data: { type: 'cinema-audio-enabled', enabled: true } });
  }
  assert.equal(huyaOpts.volume(), 0.1);

  // settings.js default & v3/v4 -> v5 migration
  const settingsScript = readFileSync(new URL('../settings.js', import.meta.url), 'utf8');
  function loadSettings(initialStorage) {
    const store = new Map(initialStorage ? [['guansai.settings.v1', JSON.stringify(initialStorage)]] : []);
    const elements = new Map();
    const makeEl = (id = '') => {
      const el = {
        id,
        value: '',
        min: '0',
        max: '100',
        checked: false,
        hidden: false,
        disabled: false,
        open: false,
        textContent: '',
        dataset: {},
        options: [],
        style: { setProperty() {} },
        addEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        hasAttribute: () => false,
        getAttribute: () => '',
        querySelector: () => null,
        querySelectorAll: () => [],
        append() {},
        replaceChildren() {},
        add(opt) { this.options.push(opt); },
        focus() {},
        close() {},
        showModal() {},
      };
      if (id === 'settings-dialog') {
        el.querySelectorAll = () => [];
      }
      return el;
    };
    const getEl = id => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const win = {
      addEventListener() {},
      dispatchEvent() {},
    };
    const doc = {
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createDocumentFragment: () => ({ append() {} }),
      createElement: () => makeEl(),
      dispatchEvent() {},
      addEventListener() {},
      activeElement: null,
      pointerLockElement: null,
    };
    runInNewContext(settingsScript, {
      window: win,
      document: doc,
      localStorage: {
        getItem: k => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      },
      matchMedia: () => ({ matches: false }),
      Option: class Option { constructor(text = '', value = '') { this.text = text; this.value = value; } },
      CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
      Event: class Event { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } },
      navigator: {},
      AbortSignal: { timeout: () => undefined },
      fetch: async () => ({ ok: false }),
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
    });
    return win.cinemaSettings.get();
  }

  const fresh = loadSettings(null);
  assert.equal(fresh.version, 6);
  assert.equal(fresh.frameLimit, 0);
  assert.equal(fresh.matchVolume, 10);
  assert.equal(fresh.sfxVolume, 10);

  assert.equal(loadSettings({ version: 5, frameLimit: 144 }).frameLimit, 0);
  assert.equal(loadSettings({ version: 6, frameLimit: 144 }).frameLimit, 144);
  assert.equal(loadSettings({ version: 5, frameLimit: 60 }).frameLimit, 60);

  assert.equal(loadSettings({ version: 3, matchVolume: 65 }).matchVolume, 10);
  assert.equal(loadSettings({ version: 3, matchVolume: 65 }).sfxVolume, 10);
  assert.equal(loadSettings({ version: 4, matchVolume: 15 }).matchVolume, 10);
  assert.equal(loadSettings({ version: 4, matchVolume: 40 }).matchVolume, 40);
  assert.equal(loadSettings({ version: 3, matchVolume: 0 }).matchVolume, 0);
  assert.equal(loadSettings({ version: 5, matchVolume: 15, sfxVolume: 55 }).matchVolume, 15);
  assert.equal(loadSettings({ version: 5, matchVolume: 15, sfxVolume: 55 }).sfxVolume, 55);
  assert.equal(loadSettings({ version: 5, matchVolume: 65, sfxVolume: 0 }).matchVolume, 65);
  assert.equal(loadSettings({ version: 5, matchVolume: 65, sfxVolume: 0 }).sfxVolume, 0);
  assert.equal(loadSettings({ version: 3, keys: { forward: 'ShiftLeft' } }).keys.forward, 'ShiftLeft');
});

test('settings dialog includes About tab with GitHub link and visible desktop label', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../room-ui.css', import.meta.url), 'utf8');
  assert.match(html, /<button[^>]*id="settings-tab-about"[^>]*role="tab"[^>]*aria-controls="settings-about"[^>]*><span>关于<\/span><\/button>/);
  assert.match(html, /<section[^>]*id="settings-about"[^>]*role="tabpanel"[^>]*aria-labelledby="settings-tab-about"[^>]*hidden>/);
  assert.match(html, /<a[^>]*href="https:\/\/github\.com\/SonicZhan\/WatchParty-3D"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(css, /\.settings-tabs button:not\(#settings-tab-visuals\):not\(#settings-tab-screen\):not\(#settings-tab-about\) span/);
  assert.match(css, /\.settings-tabs button:not\(#settings-tab-visuals\):not\(#settings-tab-screen\):not\(#settings-tab-about\)::before/);
});

test('fullscreen compact key hints include F2 settings and KOOK MP3 assets are whitelisted', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const roomCss = readFileSync(new URL('../room.css', import.meta.url), 'utf8');
  const roomUiCss = readFileSync(new URL('../room-ui.css', import.meta.url), 'utf8');
  const roomMjs = readFileSync(new URL('./room.mjs', import.meta.url), 'utf8');

  assert.match(html, /<button id="action-settings"[^>]*><kbd>F2<\/kbd><span>设置<\/span><\/button>/);
  assert.match(roomCss, /#stage\.focused :is\([^)]*#action-settings/);
  assert.doesNotMatch(roomCss, /#stage\.locked:not\(\.focused\)\s*:is\(\.actions/);
  assert.match(roomUiCss, /#stage\.locked:not\(\.focused\)\s*\.actions\s*\{[^}]*display:\s*flex/);
  assert.match(roomMjs, /'\.mp3'\s*:\s*'audio\/mpeg'/);

  for (const name of ['kook-mic-on.mp3', 'kook-mic-off.mp3', 'kook-ptt-start.mp3', 'kook-ptt-end.mp3', 'kook-user-join.mp3']) {
    const assetPath = `assets/audio/${name}`;
    assert.ok(roomMjs.includes(`'${assetPath}'`), `${assetPath} missing from server/room.mjs whitelist`);
    const assetUrl = new URL(`../${assetPath}`, import.meta.url);
    if (existsSync(assetUrl)) {
      const bytes = readFileSync(assetUrl);
      assert.ok(bytes.length > 1000, `${assetPath} unexpectedly small`);
      assert.equal(bytes.subarray(0, 3).toString('latin1'), 'ID3', `${assetPath} should have valid MP3 ID3 header`);
    }
  }
});
