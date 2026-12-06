// Positions and timestamps are milliseconds. The clock only observes the publisher.
export const serverTime = () => performance.timeOrigin + performance.now();
const targetDelay = 4500;
const tailReserve = 1200;
const resumeLead = 1800;

export class PlayoutClock {
  constructor() {
    this.phase='buffering';
    this.mediaMs=0;
    this.capMs=0;
    this.at=null;
    this.revision=0;
  }
  transition(phase) {
    if(this.phase!==phase){this.phase=phase;this.revision++;}
  }
  advance(now) {
    if(this.at!==null && this.phase==='playing'){
      this.mediaMs=Math.min(this.capMs,this.mediaMs+Math.max(0,now-this.at));
      if(this.mediaMs>=this.capMs)this.transition('stalled');
    }
    this.at=Math.max(this.at??now,now);
  }
  ingest(liveMs,firstKeyMs,now=serverTime()) {
    // Finish the elapsed interval under the old ceiling. New bytes cannot
    // retroactively advance the program through an upload outage.
    this.advance(now);
    if(!Number.isFinite(firstKeyMs))return;
    this.capMs=Math.max(this.capMs,firstKeyMs,liveMs-tailReserve);
    if(this.mediaMs<firstKeyMs){
      // A burst can evict the old position. Jump forward to a readable GOP.
      this.mediaMs=firstKeyMs;
      this.revision++;
    }
    if(this.phase==='buffering' && liveMs-firstKeyMs>=targetDelay){
      this.mediaMs=Math.max(this.mediaMs,liveMs-targetDelay);
      this.transition('playing');
    }else if(this.phase==='stalled' && this.capMs-this.mediaMs>=resumeLead){
      this.transition('playing');
    }
  }
  hold(now=serverTime()) {
    this.advance(now);
    if(this.phase==='playing'||this.phase==='stalled')this.transition('waiting');
  }
  release(now=serverTime()) {
    this.advance(now);
    if(this.phase==='waiting')this.transition(this.capMs-this.mediaMs>=250?'playing':'stalled');
  }
  snapshot(now=serverTime()) {
    this.advance(now);
    return {serverMs:this.at,mediaMs:this.mediaMs,rate:this.phase==='playing'?1:0,
      capMs:this.capMs,revision:this.revision,phase:this.phase};
  }
}
