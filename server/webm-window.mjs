/* Streaming Matroska reader for the VP8/Opus SimpleBlock profile emitted by
 * MediaRecorder. Encoded blocks are copied intact into finite-sized Clusters. */
const ids={ebml:0x1a45dfa3,segment:0x18538067,info:0x1549a966,tracks:0x1654ae6b,
  cluster:0x1f43b675,time:0xe7,simple:0xa3,scale:0x2ad7b1,entry:0xae,
  number:0xd7,type:0x83,codec:0x86};
const levelOne=new Set([ids.cluster,ids.tracks,ids.info,0x1c53bb6b,0x1254c367,0x114d9b74,0x1043a770,0x1941a469]);
const maxElement=1024*1024;
function fail(){throw Error('invalid_webm');}
function vint(buf,offset,id=false){
  if(offset>=buf.length)return null;
  const first=buf[offset];
  if(!first)fail();
  let mask=128,n=1;
  while(!(first&mask)){mask>>=1;n++;}
  if(id&&n>4)fail();
  if(offset+n>buf.length)return null;
  let value=id?first:first-mask,unknown=!id && value===mask-1;
  for(let i=1;i<n;i++){value=value*256+buf[offset+i];unknown&&=buf[offset+i]===255;}
  if(!unknown&&!Number.isSafeInteger(value))fail();
  return {value:unknown?null:value,n};
}
function header(buf,start){
  const key=vint(buf,start,true);if(!key)return null;
  const size=vint(buf,start+key.n);if(!size)return null;
  return {id:key.value,size:size.value,data:start+key.n+size.n};
}
function children(bytes,visit){
  for(let at=0;at<bytes.length;){
    const h=header(bytes,at);
    if(!h||h.size===null||h.size>bytes.length-h.data)fail();
    visit(h.id,bytes.subarray(h.data,h.data+h.size));at=h.data+h.size;
  }
}
function uint(buf){if(!buf.length||buf.length>6)fail();return buf.readUIntBE(0,buf.length);}
function sizeBytes(number){
  let n=1;while(number>=2**(7*n)-1)n++;
  const b=Buffer.alloc(n);b.writeUIntBE(number,0,n);b[0]|=1<<(8-n);return b;
}
function element(idHex,bytes){return Buffer.concat([Buffer.from(idHex,'hex'),sizeBytes(bytes.length),bytes]);}
function uintBytes(v){const b=Buffer.alloc(Math.max(1,Math.ceil(Math.log2(v+1)/8)));b.writeUIntBE(v,0,b.length);return b;}
export class WebmWindow {
  constructor({audio=true}={}){
    this.audio=audio;
    this.pending=Buffer.alloc(0);this.stage='ebml';this.offset=0;this.clusterEnd=null;
    this.timecode=null;this.scale=1e6;this.tracks=new Map();this.parts=[];this.partsBytes=0;
    this.chunks=[];this.chunkBytes=0;this.nextSeq=0;this.liveMs=0;this.baseEpochMs=null;
  }
  readTracks(payload){
    children(payload,(id,entry)=>{
      if(id!==ids.entry)return;
      let number,type,codec;
      children(entry,(key,b)=>{
        if(key===ids.number)number=uint(b);
        if(key===ids.type)type=uint(b);
        if(key===ids.codec)codec=b.toString('ascii');
      });
      if(!number||this.tracks.has(number)||(type===1&&codec!=='V_VP8')||(type===2&&codec!=='A_OPUS')||![1,2].includes(type))fail();
      this.tracks.set(number,type);
    });
    const types=new Set(this.tracks.values());
    if(this.tracks.size!==(this.audio?2:1)||!types.has(1)||types.has(2)!==this.audio)fail();
  }
  append(bytes){
    if(bytes.length+this.pending.length>2*maxElement+128)fail();
    const buf=this.pending.length?Buffer.concat([this.pending,bytes]):bytes;
    let at=0;
    while(true){
      const pos=this.offset+at;
      if(this.stage==='cluster'&&this.clusterEnd!==null&&pos>=this.clusterEnd){
        if(pos!==this.clusterEnd)fail();this.flush();this.stage='body';
      }
      const h=header(buf,at);if(!h)break;
      if(this.stage==='cluster'&&this.clusterEnd===null&&levelOne.has(h.id)){
        this.flush();this.stage='body';continue;
      }
      if(this.stage==='segment'){
        if(h.id!==ids.segment)fail();
        this.stage='body';at=h.data;continue;
      }
      if(this.stage==='body'&&h.id===ids.cluster){
        if(!this.info||!this.trackBytes)fail();
        if(!this.init)this.init=Buffer.concat([this.ebml,Buffer.from('1853806701ffffffffffffff','hex'),this.info,this.trackBytes]);
        this.stage='cluster';this.timecode=null;
        this.clusterEnd=h.size===null?null:this.offset+h.data+h.size;
        at=h.data;continue;
      }
      if(h.size===null||h.size>maxElement)fail();
      const end=h.data+h.size;
      if(this.stage==='cluster'&&this.clusterEnd!==null&&this.offset+end>this.clusterEnd)fail();
      if(end>buf.length)break;
      const payload=buf.subarray(h.data,end),raw=buf.subarray(at,end);
      if(this.stage==='ebml'){
        if(h.id!==ids.ebml||h.size>4096)fail();
        let webm=false;children(payload,(id,b)=>{if(id===0x4282)webm=b.toString()==='webm';});
        if(!webm)fail();
        this.ebml=Buffer.from(raw);this.stage='segment';
      }else if(this.stage==='body'){
        if(h.id===ids.info){
          if(this.info||h.size>131072)fail();
          this.info=Buffer.from(raw);children(payload,(id,b)=>{if(id===ids.scale)this.scale=uint(b);});
          if(this.scale<1000||this.scale>1e9)fail();
        }else if(h.id===ids.tracks){
          if(this.trackBytes||h.size>131072)fail();
          this.readTracks(payload);this.trackBytes=Buffer.from(raw);
        }else if(h.id===ids.ebml||h.id===ids.segment)fail();
      }else if(h.id===ids.time){
        if(this.timecode!==null)fail();this.timecode=uint(payload);
      }else if(h.id===ids.simple){
        this.block(payload,raw);
      }else if(h.id===0xa0){
        let block=null,hasReference=false;
        children(payload,(id,bytes)=>{if(id===0xa1){if(block)fail();block=bytes;}if(id===0xfb)hasReference=true;});
        if(!block)fail();
        this.block(block,raw,!hasReference);
      }
      at=end;
    }
    this.offset+=at;this.pending=Buffer.from(buf.subarray(at));
  }
  block(b,raw,groupRandomAccess){
    const track=vint(b,0);
    if(!track||!this.tracks.has(track.value)||b.length<=track.n+3||this.timecode===null)fail();
    const flags=b[track.n+2],video=this.tracks.get(track.value)===1;
    if(video && (flags&6))fail();
    const pts=(this.timecode+b.readInt16BE(track.n))*this.scale/1e6;
    if(pts< -1000 || pts>30*86400000)fail();
    const data=track.n+3;
    const key=video&&(groupRandomAccess??!!(flags&128))&&!(b[data]&1)&&b.length>=data+10&&b[data+3]===157&&b[data+4]===1&&b[data+5]===42;
    if(!this.started&&!key)return;
    if(!this.started){this.started=true;this.baseEpochMs=Date.now()-pts;}
    if(this.parts.length&&(key||pts-this.startMs>=300||this.partsBytes+raw.length>maxElement))this.flush();
    if(!this.parts.length){this.startMs=pts;this.endMs=pts;this.key=key;}
    this.endMs=Math.max(this.endMs,pts);
    this.parts.push(Buffer.from(raw));this.partsBytes+=raw.length;
  }
  flush(){
    if(!this.parts.length)return;
    const time=element('e7',uintBytes(this.timecode));
    const data=element('1f43b675',Buffer.concat([time,...this.parts]));
    const chunk={seq:this.nextSeq++,timeMs:this.startMs,endMs:this.endMs,key:this.key,data};
    this.chunks.push(chunk);this.chunkBytes+=data.length;this.liveMs=Math.max(this.liveMs,this.endMs);
    this.parts=[];this.partsBytes=0;
    while(this.chunks.length && (this.chunkBytes>12*1024*1024||this.chunks.length>320||this.liveMs-this.chunks[0].timeMs>45000)){
      this.chunkBytes-=this.chunks.shift().data.length;
    }
    while(this.chunks.length&&!this.chunks[0].key)this.chunkBytes-=this.chunks.shift().data.length;
  }
}
