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
