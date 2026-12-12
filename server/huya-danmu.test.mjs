import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHuyaDanmu, parseHuyaDanmu} from './huya-danmu.mjs';
const s=(tag,value)=>Buffer.concat([Buffer.from([(tag<<4)|6,Buffer.byteLength(value)]),Buffer.from(value)]);
const bytes=(tag,value)=>Buffer.concat([Buffer.from([(tag<<4)|13,0,0,value.length]),value]);
function packet(content){
  const body=Buffer.concat([Buffer.from([0x0a]),s(2,'viewer'),Buffer.from([0x0b]),s(3,content)]);
  const push=Buffer.concat([Buffer.from([0x11,0x05,0x78]),bytes(2,body)]);
  return Buffer.concat([Buffer.from([0x00,0x07]),bytes(1,push)]);
}
test('parses live chat and rejects truncated or unrelated packets',()=>{
  assert.deepEqual(parseHuyaDanmu(packet('真实弹幕测试')),['真实弹幕测试']);
  assert.deepEqual(parseHuyaDanmu(packet('测试').subarray(0,5)),[]);
  assert.deepEqual(parseHuyaDanmu(Buffer.from([0,3])),[]);
  assert.deepEqual(parseHuyaDanmu(packet('\u0000')),[]);
});

test('createHuyaDanmu revokes kicked/logged-out groups and cleans ping timers on close (S14)',()=>{
  const danmu=createHuyaDanmu({makeSocket:()=>Object.assign(new EventEmitter(),{terminate(){}})});
  const makeRes=()=>{
    const r=new EventEmitter();
    r.destroyed=false;r.writableEnded=false;r.writableLength=0;
    r.writeHead=()=>{};r.write=()=>{};r.end=()=>{r.writableEnded=true;};
    return r;
  };
  const reqA=new EventEmitter(), resA=makeRes();
  const reqB=new EventEmitter(), resB=makeRes();
  danmu.route(reqA,resA,{group:'g-kick',until:Date.now()+60_000});
  danmu.route(reqB,resB,{group:'g-stay',until:Date.now()+60_000});
  danmu.revokeGroup('g-kick');
  assert.equal(resA.writableEnded,true);
  assert.equal(resB.writableEnded,false);
  danmu.close();
  assert.equal(resB.writableEnded,true);
});
