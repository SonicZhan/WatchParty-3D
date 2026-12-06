import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import net from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';

const jpeg='/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==';
test('real peers share board designs while legacy sword attacks are ignored', {timeout:16000},async t=>{
  const probe=net.createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const data=await mkdtemp(path.join(tmpdir(),'cinema-props-'));
  const origin='http://127.0.0.1:'+port, password='prop-network-only', roomId='97531864';
  const child=spawn(process.execPath,[fileURLToPath(new URL('./room.mjs',import.meta.url))],
    {env:{...process.env,ROOM_PORT:String(port),ROOM_DATA_DIR:data,ROOM_PASSWORD:password,ROOM_ID:roomId,ROOM_PUBLIC_URL:''}});
  const sockets=[];
  t.after(async()=>{
    for(const ws of sockets)ws.terminate();
    if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(data,{force:true,recursive:true});
  });
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('server exited early');})]);
  async function join(name) {
    const res=await fetch(origin+'/api/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({name,password,roomId})});
    assert.equal(res.status,200);
    const ws=new WebSocket(origin.replace('http:','ws:')+'/ws',{headers:{origin,cookie:res.headers.get('set-cookie').split(';')[0]}});
    sockets.push(ws);
    const events=[];
    ws.on('message',raw=>events.push(JSON.parse(raw)));
    async function next(type,filter=()=>true) {
      for(let i=0;i<220;i++) {
        const index=events.findIndex(e=>e.type===type && filter(e));
        if(index>=0)return events.splice(index,1)[0];
        await delay(8);
      }
      assert.fail('missing '+type+' for '+name);
    }
    const hello=await next('welcome');
    return {hello,id:hello.selfId,next,events,send:event=>ws.send(JSON.stringify(event))};
  }
  const a=await join('Alice'), b=await join('Bob');
  const art='data:image/jpeg;base64,'+jpeg,design={team:'NAVI',art};
  a.send({type:'prop-design',design});
  assert.deepEqual((await b.next('prop-design')).design,design);
  const bad=Buffer.from(jpeg,'base64');
  bad.writeUInt16BE(513,bad.indexOf(Buffer.from([255,192]))+7);
  for(const art of ['data:text/html;base64,aA==','data:image/jpeg;base64,'+bad.toString('base64'),'x'.repeat(24001)])
    a.send({type:'prop-design',design:{team:'bad',art}});
  const v=b.hello.peers.find(peer=>peer.id===b.id).state;
  const pose={x:v.x,z:v.z-.45,yaw:0,item:'lightboard',raised:true,stunned:true};
  a.send({type:'seat',seat:null});
  a.send({type:'state',state:pose});
  const observed=(await b.next('state',e=>e.id===a.id)).state;
  assert.equal(observed.item,'lightboard');assert.equal(observed.raised,true);assert.equal('stunned' in observed,false);
  const c=await join('Charlie'), snapshot=c.hello.peers.find(peer=>peer.id===a.id);
  assert.deepEqual(snapshot.propDesign,design);
  assert.equal(b.events.filter(e=>e.type==='prop-design').length,0);
  assert.equal(snapshot.state.item,'lightboard');
  assert.equal(snapshot.state.raised,true);
  const legacyPose={...pose,item:'sword',swing:.2};
  a.send({type:'state',state:legacyPose});
  const sanitized=(await b.next('state',e=>e.id===a.id && e.state.item==='')).state;
  assert.equal(sanitized.raised,false);
  assert.equal('swing' in sanitized,false);
  a.send({type:'attack',state:legacyPose});
  a.send({type:'attack'});
  // A support change on the same socket is ordered after both attack messages.
  a.send({type:'support',team:'Spirit'});
  for(const viewer of [b,c]) {
    await viewer.next('support',e=>e.id===a.id && e.team==='Spirit');
    assert.equal(viewer.events.some(e=>e.type==='hit' ||
      (e.id===b.id && (e.type==='seat' || e.type==='state'))),false);
  }
  const d=await join('Dana');
  const victim=d.hello.peers.find(peer=>peer.id===b.id);
  assert.equal(victim.seat,b.hello.ticket.seat);
  assert.deepEqual(victim.state,v);
  a.send({type:'state',state:{...pose,item:'artboard'}});
  const board=(await b.next('state',e=>e.id===a.id)).state;
  assert.equal(board.item,'artboard');
  assert.equal(board.raised,true);
  // Flashlight toggle syncs to existing peers and late joiners.
  await delay(80);
  a.send({type:'state',state:{...pose,item:'flashlight',raised:true}});
  const flashOn=(await b.next('state',e=>e.id===a.id && e.state.item==='flashlight')).state;
  assert.equal(flashOn.raised,true);
  const ePeer=await join('Eve');
  const flashSnap=ePeer.hello.peers.find(peer=>peer.id===a.id).state;
  assert.equal(flashSnap.item,'flashlight');
  assert.equal(flashSnap.raised,true);
  await delay(80);
  a.send({type:'state',state:{...pose,item:'flashlight',raised:false}});
  const flashOff=(await b.next('state',e=>e.id===a.id && e.state.item==='flashlight' && !e.state.raised)).state;
  assert.equal(flashOff.raised,false);
  // Binoculars lift pose syncs to existing peers.
  await delay(80);
  a.send({type:'state',state:{...pose,item:'binoculars',raised:true}});
  const binoUp=(await b.next('state',e=>e.id===a.id && e.state.item==='binoculars')).state;
  assert.equal(binoUp.raised,true);
  await delay(80);
  a.send({type:'state',state:{...pose,item:'binoculars',raised:false}});
  const binoDown=(await b.next('state',e=>e.id===a.id && e.state.item==='binoculars' && !e.state.raised)).state;
  assert.equal(binoDown.raised,false);
  // Team jersey equips on body slot and syncs across peers alongside head/face gear.
  a.send({type:'gear',gear:{head:'top-hat',face:'sunglasses',body:'team-jersey'}});
  const geared=(await b.next('gear',e=>e.id===a.id)).gear;
  assert.deepEqual(geared,{head:'top-hat',face:'sunglasses',body:'team-jersey'});
});
