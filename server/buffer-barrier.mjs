// Feedback describes a single contiguous playable interval, never disjoint ranges.
const freshMs=8000, maxWait=19000, readyLead=1950, lowLead=520;
function covers(s,target,lead,liveMs){
  return s?.ready && Number.isFinite(s.bufferedStart) && Number.isFinite(s.bufferedEnd) &&
    s.bufferedStart<=target+100 && Math.min(s.bufferedEnd,liveMs+100)>=target+lead;
}
export class BufferBarrier {
  constructor(clock){
    this.clock=clock;this.reports=new Map();this.seen=new Map();this.bypassed=new Set();
    this.deadline=null;this.starts=[];this.cooldown=0;
  }
  report(id,data,now){this.reports.set(id,{...data,time:now});}
  tick(ids,now,liveMs){
    const active=new Set(ids);
    for(const id of this.seen.keys())if(!active.has(id)){
      this.seen.delete(id);this.reports.delete(id);this.bypassed.delete(id);
    }
    for(const id of ids)if(!this.seen.has(id))this.seen.set(id,now);
    const point=this.clock.snapshot(now).mediaMs;
    const relevant=ids.filter(id=>{
      const s=this.reports.get(id);
      if(s?.hidden||now-(s?.time??this.seen.get(id))>=freshMs){
        this.bypassed.add(id);return false;
      }
      if(this.bypassed.has(id) && covers(s,point,readyLead,liveMs))this.bypassed.delete(id);
      return !this.bypassed.has(id);
    });
    const two=ids.length===2 && relevant.length===2;
    const unready=relevant.filter(id=>!covers(this.reports.get(id),point,readyLead,liveMs));
    this.starts=this.starts.filter(at=>now-at<60000);
    if(this.deadline!==null){
      if(!two || !unready.length || now>=this.deadline){
        if(two&&now>=this.deadline)for(const id of unready)this.bypassed.add(id);
        this.deadline=null;this.cooldown=now+3000;this.clock.release(now);
      }
    }else if(two && this.clock.phase==='playing' && now>=this.cooldown && this.starts.length<2){
      const low=relevant.some(id=>{
        const s=this.reports.get(id);
        return !s || (now-s.time<=2200 && !covers(s,point,lowLead,liveMs));
      });
      if(low){this.clock.hold(now);this.deadline=now+maxWait;this.starts.push(now);}
    }
    return {phase:this.deadline===null?'idle':'waiting',targetMs:point,deadlineServerMs:this.deadline,
      waitingFor:this.deadline===null?[]:unready,bypassed:[...this.bypassed]};
  }
}
