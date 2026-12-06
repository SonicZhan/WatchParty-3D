import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseHuyaDanmu} from './huya-danmu.mjs';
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
