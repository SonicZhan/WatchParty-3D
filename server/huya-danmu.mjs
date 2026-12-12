// Huya topic subscription and TARS layout adapted from junlive (MIT),
// Copyright (c) 2026 峻峻尼 (junjunni); see HUYA-DANMU-LICENSE.txt.
import WebSocket from 'ws';
import { createDanmuHub } from './danmu-sse.mjs';

const uid='333393123';
const num=(tag,n)=>n<128?Buffer.from([tag<<4,n]):Buffer.from([(tag<<4)|1,n>>8,n&255]);
const text=(tag,s)=>Buffer.concat([Buffer.from([(tag<<4)|6,Buffer.byteLength(s)]),Buffer.from(s)]);
const topics=Buffer.concat([Buffer.from([9]),num(0,2),text(0,`live:${uid}`),text(0,`chat:${uid}`),text(1,'')]);
const register=Buffer.concat([num(0,16),Buffer.from([0x1d,0]),num(0,topics.length),topics]);
const heartbeat=Buffer.from('00031d0000690000006910032c3c4c56086f6e6c696e657569660f4f6e557365724865617274426561747d00003c0800010604745265711d00002f0a0a0c1600260036076164725f77617046000b1203aef00f2203aef00f3c426d5202605c60017c82000bb01f9cac0b8c980ca80c','hex');

function fields(buffer) {
  let offset=0, count=0;
  const take=n=>{if(n<0||offset+n>buffer.length)throw Error('bad TARS length');const b=buffer.subarray(offset,offset+n);offset+=n;return b;};
  function value(type,depth) {
    if(depth>12||++count>10000)throw Error('TARS limit');
    if(type===0)return take(1).readInt8();
    if(type===1)return take(2).readInt16BE();
    if(type===2)return take(4).readInt32BE();
    if(type===3)return Number(take(8).readBigInt64BE());
    if(type===4)return take(4).readFloatBE();
    if(type===5)return take(8).readDoubleBE();
    if(type===6)return take(take(1)[0]).toString();
    if(type===7)return take(take(4).readUInt32BE()).toString();
    if(type===12)return 0;
    if(type===13){const item=head();if(item.type!==0)throw Error('bad TARS byte list');return take(field(depth+1).value);}
    if(type===9){const n=field(depth+1).value;if(n<0||n>10000)throw Error('bad TARS list');return Array.from({length:n},()=>field(depth+1).value);}
    if(type===8){const n=field(depth+1).value;if(n<0||n>10000)throw Error('bad TARS map');for(let i=0;i<n*2;i++)field(depth+1);return null;}
    if(type===10)return object(depth+1,true);
    throw Error('unknown TARS type');
  }
  function head(){const b=take(1)[0];return {tag:(b>>4)===15?take(1)[0]:b>>4,type:b&15};}
  function field(depth){const h=head();return {...h,value:value(h.type,depth)};}
  function object(depth,struct=false){const out={};while(offset<buffer.length){const h=head();if(h.type===11){if(!struct)throw Error('unexpected TARS end');return out;}out[h.tag]=value(h.type,depth);}if(struct)throw Error('unterminated TARS struct');return out;}
  return object(0);
}

export function parseHuyaDanmu(data) {
  try {
    const top=fields(data);if(top[0]!==7||!Buffer.isBuffer(top[1]))return [];
    const message=fields(top[1]);if(!Buffer.isBuffer(message[2]))return [];
    const payload=fields(message[2]);
    const messages=[];
    if(message[1]===1400 && typeof payload[3]==='string')messages.push(payload[3]);
    if(Array.isArray(payload[4])) for(const item of payload[4]) if(typeof item?.[2]==='string')messages.push(item[2]);
    return messages.map(s=>s.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim()).filter(s=>s && [...s].length<=150).slice(0,30);
  } catch {return [];}
}

export function createHuyaDanmu({
  getCapacity,
  makeSocket = () => new WebSocket('wss://cdnws.api.huya.com', {
    perMessageDeflate: false, handshakeTimeout: 8000, maxPayload: 1024 * 1024,
  }),
} = {}) {
  let socket, heartbeatTimer, retry;
  const hub = createDanmuHub({ getCapacity, connect, stop });
  function stop() {
    clearTimeout(retry);
    retry = undefined;
    clearInterval(heartbeatTimer);
    const old = socket;
    socket = undefined;
    old?.terminate();
  }
  function connect() {
    if (socket || retry || !hub.active) return;
    const connection = socket = makeSocket();
    connection.on('open', () => {
      if (connection !== socket) return;
      connection.send(register);
      connection.send(heartbeat);
      heartbeatTimer = setInterval(() => {
        if (connection.readyState === WebSocket.OPEN) connection.send(heartbeat);
      }, 20000);
    });
    connection.on('message', data => {
      if (connection === socket && hub.active) {
        for (const content of parseHuyaDanmu(data)) hub.publish(content);
      }
    });
    connection.on('error', () => {});
    connection.on('close', () => {
      if (socket !== connection) return;
      clearInterval(heartbeatTimer);
      socket = undefined;
      if (hub.active) retry = setTimeout(() => { retry = undefined; connect(); }, 5000);
    });
  }
  return hub;
}
