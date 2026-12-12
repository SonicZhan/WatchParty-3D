import {randomUUID,randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {WebmWindow} from './webm-window.mjs';
import {PlayoutClock,serverTime} from './playout-clock.mjs';
import {BufferBarrier} from './buffer-barrier.mjs';

const mime='video/webm;codecs=vp8,opus';
const allowedMimes=new Set(['video/webm;codecs=vp8,opus','video/webm;codecs=vp8']);
const maxUpload=768*1024;
const uploadBytesPerSecond=640*1024;
const maxBatchBytes=768*1024;
function matches(a,b){
  if(typeof a!=='string'||a.length!==b.length)return false;
  const left=Buffer.from(a),right=Buffer.from(b);
  return left.length===right.length && timingSafeEqual(left,right);
}
function budget(cap){return {value:cap,last:performance.now()};}
function spend(b,amount,rate,cap){
  const now=performance.now();
  b.value=Math.min(cap,b.value+(now-b.last)*rate/1000);b.last=now;
  if(amount>b.value)return false;
  b.value-=amount;return true;
}
async function takeUpload(req){
  let len=0;const pieces=[];
  for await(const piece of req){len+=piece.length;if(len>maxUpload)throw Error('upload_too_large');pieces.push(piece);}
  if(!len)throw Error('empty_upload');
  return Buffer.concat(pieces,len);
}
export function createWatchRelay({members,broadcast,reply,body,session,originOK,channelManaged=false,canStart=null,authorizeHost=null,onIdle=null}){
  let source=null,downloads=0;
  const hostRateState={watchBudget:null,watchReads:0};
  function stop(){
    if(!source)return;
    const id=source.id;source=null;
    broadcast({type:'watch-status',active:false,id});
  }
  function sweep(){
    const t=Date.now();
    if(source && (t-source.lastUpload>20000||t-source.lastProgress>25000)) stop();
    if(!source) onIdle?.(t);
  }
  const idle=setInterval(sweep,2000);idle.unref();
  const ended=id=>{if(source?.owner===id)stop();else if(source)updateBarrier(serverTime());};
  const updateBarrier=now=>source.barrier.tick([...members.keys()],now,source.window.liveMs);
  function status(){
    const now=serverTime();
    if(!source)return {active:false,serverNow:now};
    const {window:w,id}=source;
    const barrier=updateBarrier(now);
    return {active:true,serverNow:now,id,mime:source.mime||mime,barrier,playout:source.clock.snapshot(now),ready:!!w.init&&!!w.chunks.length,
      firstSeq:w.chunks[0]?.seq??-1,lastSeq:w.chunks.at(-1)?.seq??-1,liveMs:w.liveMs,
      anchors:w.chunks.filter(c=>c.key).map(({seq,timeMs})=>({seq,timeMs})),baseEpochMs:w.baseEpochMs};
  }
  async function route(req,res,url){
    sweep();
    const s=session(req);
    const post=req.method==='POST',key=url.pathname.slice('/api/watch/'.length);
    const hostOk=Boolean(post&&(key==='start'||key==='upload'||key==='stop')&&authorizeHost&&authorizeHost(req));
    const member=s&&[...members.values()].find(p=>p.user.group===s.group);
    if(!member&&!hostOk)return reply(res,401,{error:'join_room_first'});
    if(post&&!originOK(req,true))return reply(res,403,{error:'invalid_origin'});
    if(post&&key!=='upload'&&!/^application\/json\b/i.test(req.headers['content-type']||''))return reply(res,415,{error:'invalid_content_type'});
    if(post&&key==='start'){
      const d=await body(req);
      const bypassManaged=Boolean(canStart&&canStart(req,d?.peerId,d?.sessionId));
      if(d?.sessionId!=null&&!bypassManaged)return reply(res,409,{error:'stale_share'});
      if(channelManaged&&!bypassManaged)return reply(res,409,{error:'room_channel_managed'});
      const isHostStart=hostOk&&d?.peerId==='host';
      if(!d||(!isHostStart&&members.get(d.peerId)?.user.group!==s?.group))return reply(res,403,{error:'invalid_peer'});
      const normMime=typeof d.mime==='string'?d.mime.replace(/[ "\s]/g,'').toLowerCase():'';
      if(!allowedMimes.has(normMime))return reply(res,415,{error:'unsupported_mime'});
      if(d.replaceId!==undefined){
        // Only the current sharer may rotate the WebM stream. Never splice two EBML headers.
        if(!source||source.uploading||!bypassManaged||!d.sessionId||source.sessionId!==d.sessionId||
            source.id!==d.replaceId||source.owner!==d.peerId||!matches(req.headers['x-watch-key'],source.key))
          return reply(res,409,{error:'stale_share'});
      }else if(source)return reply(res,409,{error:'source_busy'});
      const now=Date.now();
      source={id:randomUUID(),owner:d.peerId,mime:normMime,key:randomBytes(24).toString('base64url'),window:new WebmWindow({audio:normMime===mime}),clock:new PlayoutClock(),
        sessionId:d.sessionId,next:0,lastHash:null,lastUpload:now,lastProgress:now,uploading:false,budget:source?.budget??budget(2*maxUpload)};
      source.barrier=new BufferBarrier(source.clock);
      broadcast({type:'watch-status',id:source.id,active:true});
      return reply(res,201,{id:source.id,uploadKey:source.key,uploadBytesPerSecond,maxUploadBytes:maxUpload,canReplace:!!d.sessionId});
    }
    if(req.method==='GET'&&key==='status')return reply(res,200,status());
    const current=source;
    if(!current)return reply(res,410,{error:'ended'});
    if(post&&key==='feedback'){
      const d=await body(req);
      if(source!==current||d?.id!==current.id)return reply(res,410,{error:'wrong_epoch'});
      const p=members.get(d.peerId);
      if(!p||p.user.group!==s?.group)return reply(res,403,{error:'invalid_peer'});
      const {bufferedStart,bufferedEnd,ready,hidden}=d;
      const empty=bufferedStart===null&&bufferedEnd===null;
      if(typeof ready!=='boolean'||typeof hidden!=='boolean'||(!empty&&(!Number.isFinite(bufferedStart)||
        !Number.isFinite(bufferedEnd)||bufferedStart<0||bufferedEnd<bufferedStart)))
        return reply(res,400,{error:'invalid_feedback'});
      p.feedbackBudget??=budget(8);
      if(!spend(p.feedbackBudget,1,4,8))return reply(res,429,{error:'feedback_rate'});
      current.barrier.report(p.id,{bufferedStart,bufferedEnd,ready,hidden},serverTime());
      return reply(res,200,status());
    }
    if(post&&(key==='upload'||key==='stop')){
      const ownerOk=current.owner==='host'?hostOk:(members.get(current.owner)?.user.group===s?.group);
      if(!matches(req.headers['x-watch-key'],current.key)||!ownerOk)return reply(res,403,{error:'not_owner'});
      if(key==='stop'){
        const d=await body(req);
        if(source!==current||d?.id!==current.id)return reply(res,409,{error:'wrong_epoch'});
        stop();return reply(res,200,{ok:true});
      }
      if(url.searchParams.get('id')!==current.id)return reply(res,410,{error:'wrong_epoch'});
      if(current.uploading)return reply(res,409,{error:'upload_in_progress',nextSeq:current.next});
      if(!/^application\/octet-stream\b/i.test(req.headers['content-type']||''))return reply(res,415,{error:'invalid_content_type'});
      const seqText=url.searchParams.get('seq');
      if(!/^\d{1,12}$/.test(seqText)||Number(seqText)>current.next||Number(seqText)<current.next-1)
        return reply(res,409,{error:'sequence',nextSeq:current.next});
      current.uploading=true;
      try{
        const bytes=await takeUpload(req);
        if(source!==current)return reply(res,410,{error:'ended'});
        if(!spend(current.budget,bytes.length,uploadBytesPerSecond,2*maxUpload)){
          const retryAfterMs=Math.ceil((bytes.length-current.budget.value)*1000/uploadBytesPerSecond);
          res.setHeader('Retry-After',String(Math.ceil(retryAfterMs/1000)));
          return reply(res,429,{error:'upload_rate',retryAfterMs,nextSeq:current.next});
        }
        const digest=createHash('sha256').update(bytes).digest('hex');
        if(Number(seqText)===current.next-1){
          if(digest!==current.lastHash)return reply(res,409,{error:'retry_mismatch',nextSeq:current.next});
        }else{
          const w=current.window, before=w.liveMs;
          try{w.append(bytes);}catch{stop();return reply(res,422,{error:'invalid_webm'});}
          current.clock.ingest(w.liveMs,w.chunks[0]?.timeMs);
          updateBarrier(serverTime());
          if(w.liveMs>before)current.lastProgress=Date.now();
          current.lastHash=digest;current.next++;current.lastUpload=Date.now();
        }
        return reply(res,200,{ok:true,nextSeq:current.next});
      }catch(e){return reply(res,e.message==='upload_too_large'?413:400,{error:'invalid_upload'});}
      finally{current.uploading=false;}
    }
    if(req.method!=='GET'||(key!=='init'&&key!=='chunk'))return reply(res,404,{error:'not_found'});
    if(url.searchParams.get('id')!==current.id)return reply(res,410,{error:'wrong_epoch'});
    const w=current.window;
    let parts=w.init?[w.init]:[],size=w.init?.length||0,nextSeq=null;
    if(key==='chunk'){
      const raw=url.searchParams.get('seq');
      if(!/^\d{1,12}$/.test(raw))return reply(res,400,{error:'invalid_seq'});
      const count=url.searchParams.get('count')??'1';
      if(!/^(?:[1-9]|1[0-2])$/.test(count))return reply(res,400,{error:'invalid_count'});
      const seq=Number(raw);
      if(seq<w.nextSeq && seq<(w.chunks[0]?.seq??w.nextSeq))return reply(res,410,{error:'evicted'});
      const first=seq-(w.chunks[0]?.seq??0);
      parts=[];size=0;
      for(let i=0;i<Number(count);i++){
        const chunk=w.chunks[first+i];
        if(!chunk || (parts.length && size+chunk.data.length>maxBatchBytes))break;
        // A single large keyframe can exceed the batch target and must remain intact.
        parts.push(chunk.data);size+=chunk.data.length;
      }
      nextSeq=seq+parts.length;
    }
    if(!parts.length)return reply(res,404,{error:'not_ready'});
    const rateActor=s||hostRateState;
    rateActor.watchBudget??=budget(4*1024*1024);
    if(downloads>=32||(rateActor.watchReads??0)>=8||!spend(rateActor.watchBudget,size,2*1024*1024,4*1024*1024))
      return reply(res,429,{error:'read_rate'});
    downloads++;rateActor.watchReads=(rateActor.watchReads??0)+1;
    res.once('close',()=>{downloads--;rateActor.watchReads--;});
    res.setTimeout(5000,()=>res.destroy());
    if(nextSeq!==null)res.setHeader('X-Watch-Next-Seq',String(nextSeq));
    res.writeHead(200,{'content-type':'video/webm','content-length':size,'cache-control':'private, no-store'});
    for(let i=0;i<parts.length-1;i++)res.write(parts[i]);
    res.end(parts.at(-1));
  }
  return {route,ended,forceStop:stop,close(){clearInterval(idle);stop();}};
}
