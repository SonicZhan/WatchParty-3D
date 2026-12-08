import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
