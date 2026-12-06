// Only programme identity and playhead seconds travel through this service.
export class ProgrammeClocks {
  constructor(now=()=>performance.timeOrigin+performance.now()) {
    this.now=now;this.programmes=new Map();this.viewers=new Map();
  }
  leave(peerId,run){
    const old=this.viewers.get(peerId);
    if(!old || (run && run!==old.run))return;
    old.programme.peers.delete(peerId);this.viewers.delete(peerId);
    if(!old.programme.peers.size)this.programmes.delete(old.programme.videoId);
  }
  sweep(at=this.now()){
    for(const [id,v] of this.viewers)if(at-v.seen>16000)this.leave(id);
  }
  sample(peerId,run,videoId,seconds,verified=false){
    const at=this.now();this.sweep(at);
    const old=this.viewers.get(peerId);
    if(old && old.programme.videoId!==videoId)this.leave(peerId);
    let p=this.programmes.get(videoId);
    if(!p){
      p={videoId,base:Math.max(0,seconds-6),at,peers:new Set()};this.programmes.set(videoId,p);
    }
    const target=p.base+Math.max(0,at-p.at)/1000;
    const offset=seconds-target;
    p.peers.add(peerId);this.viewers.set(peerId,{run,programme:p,seen:at,offset,verified:verified&&Math.abs(offset)<.55});
    const recent=[...p.peers].map(id=>this.viewers.get(id)).filter(v=>at-v.seen<4000);
    const offsets=recent.map(v=>v.offset);
    const pairDeltaMs=recent.length>1?Math.round((Math.max(...offsets)-Math.min(...offsets))*1000):null;
    const roomAligned=pairDeltaMs!==null&&pairDeltaMs<=350&&recent.length===p.peers.size&&recent.every(v=>v.verified);
    return {videoId,serverMs:at,seconds:target,watchers:p.peers.size,pairDeltaMs,roomAligned};
  }
}
export function createProgrammeClockRoute({members,session,body,reply,originOK}){
  const clocks=new ProgrammeClocks();
  const timer=setInterval(()=>clocks.sweep(),8000);timer.unref();
  async function route(req,res){
    if(req.method!=='POST')return reply(res,405,{error:'method_not_allowed'});
    if(!originOK(req,true))return reply(res,403,{error:'invalid_origin'});
    const user=session(req);if(!user)return reply(res,401,{error:'join_room_first'});
    if(!/^application\/json\b/i.test(req.headers['content-type']||''))return reply(res,415,{error:'invalid_content_type'});
    const data=await body(req);
    const p=members.get(data?.peerId);
    if(!p||p.user.group!==user.group)return reply(res,403,{error:'invalid_peer'});
    if(typeof data.run!=='string'||!/^[-a-zA-Z0-9]{8,64}$/.test(data.run))return reply(res,400,{error:'invalid_run'});
    const now=performance.now();
    if(!p.clockRate || now-p.clockRate.start>=10000)p.clockRate={start:now,count:0};
    if(++p.clockRate.count>18)return reply(res,429,{error:'rate_limited'});
    if(data.leave===true){clocks.leave(p.id,data.run);return reply(res,200,{ok:true});}
    if(typeof data.videoId!=='string'||!/^[A-Za-z0-9_-]{11}$/.test(data.videoId)||
       !Number.isFinite(data.seconds)||data.seconds<.25||data.seconds>366*86400)return reply(res,400,{error:'bad_sample'});
    return reply(res,200,clocks.sample(p.id,data.run,data.videoId,data.seconds,data.verified===true));
  }
  return {route,leave:id=>clocks.leave(id),close:()=>clearInterval(timer)};
}
