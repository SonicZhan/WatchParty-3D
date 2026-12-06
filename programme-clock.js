'use strict';
window.createProgrammeClock = function createProgrammeClock({getPlayer,getVideoId,onStatus=()=>{}}) {
  let allowed=false;
  try{allowed=parent!==window && parent.location.origin===location.origin;}catch{}
  let peer=null, run='', epoch=0, timer=null, pending=false, registered=false;
  let last=null, id=null, stable=0, misses=0, attempts=[], lastSeek=-Infinity;
  let probe={};
  let rateControl=null,rateBlocked=false,hold=null,land=null,seekLead=0,seekCount=0,previousLanding=null;
  const url='/api/programme/clock';
  const status=(phase,driftMs=null,watchers=0,aligned=false,roomAligned=false)=>
    onStatus({phase,driftMs,watchers,aligned,roomAligned,...probe,
      seekAgeMs:Number.isFinite(lastSeek)?Math.round(performance.now()-lastSeek):null});
  function reset(){
    finishHold();restoreRate();rateBlocked=false;land=null;seekLead=0;seekCount=0;previousLanding=null;
    last=null;id=null;stable=0;misses=0;attempts=[];lastSeek=-Infinity;probe={};
  }
  function restoreRate(){
    const c=rateControl;rateControl=null;
    if(c){clearTimeout(c.timer);try{if(c.player.getPlaybackRate()===c.rate)c.player.setPlaybackRate(1);}catch{}}
  }
  function finishHold(){
    const h=hold;hold=null;
    if(h){clearTimeout(h.timer);try{if(h.player.getPlayerState()===2)h.player.playVideo();}catch{}}
  }
  function trimRate(player,error,now){
    if(rateControl && rateControl.player===player){
      const c=rateControl;
      if(now-c.at>2000 && player.getPlaybackRate()!==c.rate){restoreRate();rateBlocked=true;}
      else if(Math.abs(error)<.22 || Math.sign(c.error)!==Math.sign(error)){restoreRate();return false;}
      else return true;
    }
    if(rateBlocked||Math.abs(error)<.42||Math.abs(error)>8||player.getPlaybackRate?.()!==1)return false;
    const rates=player.getAvailablePlaybackRates?.()||[];
    const choices=(error>0 ? [.5,.75] : [1.5,1.25]).filter(r=>rates.includes(r));
    if(!choices.length)return false;
    const rate=Math.abs(error)<1.2?choices.at(-1):choices[0];
    player.setPlaybackRate(rate);
    const c={player,rate,error,at:now,timer:null};
    rateControl=c;
    c.timer=setTimeout(()=>{
      if(rateControl!==c)return;
      if(player.getPlaybackRate()!==c.rate)rateBlocked=true;
      restoreRate();
    },Math.min(18000,Math.max(450,Math.abs(error/(rate-1))*1000)));
    return true;
  }
  function sendLeave(){
    if(!peer||!registered)return;
    registered=false;
    void fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},keepalive:true,
      body:JSON.stringify({peerId:peer,run,leave:true})}).catch(()=>{});
  }
  function activePlayer(){
    const player=getPlayer(),videoId=getVideoId();
    if(!player||!/^[\w-]{11}$/.test(videoId||'')||typeof player.getVideoUrl!=='function')return null;
    const address=new URL(player.getVideoUrl());
    const actual=address.searchParams.get('v')||address.pathname.split('/').filter(Boolean).at(-1);
    return actual===videoId?{player,videoId}:null;
  }
  async function tick(){
    if(!allowed||!peer||pending)return;
    const generation=epoch;
    pending=true;
    try{
      const source=activePlayer();
      if(!source||document.hidden){sendLeave();reset();status('idle');return;}
      const {player,videoId}=source;
      if(id!==videoId){sendLeave();reset();id=videoId;}
      probe.playerState=player.getPlayerState();probe.videoId=videoId;
      if(probe.playerState!==1){if(!hold)restoreRate();last=null;stable=0;status(hold?'adjusting':'waiting');return;}
      const observed=player.getCurrentTime(),sent=performance.now();
      probe.apiSeconds=observed;
      if(!Number.isFinite(observed)||observed<=.25){stable=0;status('waiting');return;}
      // Establish that playback really advances. Ads, an unstarted embed, a
      // buffering frame and a play command alone cannot seed the room clock.
      const step=last?observed-last.seconds:0, elapsed=last?(sent-last.at)/1000:0;
      last={seconds:observed,at:sent};
      if(elapsed<=0||step<elapsed*.35||step>elapsed*1.8){stable=0;status('calibrating');return;}
      registered=true;
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
        body:JSON.stringify({peerId:peer,run,videoId,seconds:observed,verified:stable>=2}),
        signal:AbortSignal.timeout(3500)});
      if(generation!==epoch)return;
      probe.httpStatus=r.status;
      if(!r.ok){stable=0;status('native');return;}
      const anchor=await r.json(),received=performance.now(),rtt=received-sent;
      if(generation!==epoch||activePlayer()?.player!==player||player.getPlayerState()!==1||anchor.videoId!==videoId)return;
      if(!Number.isFinite(anchor.seconds)||rtt>1200){stable=0;status('calibrating');return;}
      const desired=anchor.seconds+rtt/2000, current=player.getCurrentTime(), duration=player.getDuration();
      Object.assign(probe,{apiSeconds:current,durationSeconds:duration,targetSeconds:desired,rttMs:Math.round(rtt),
        pairDeltaMs:anchor.pairDeltaMs??null,availableRates:player.getAvailablePlaybackRates?.()??[]});
      const error=current-desired,drift=Math.round(error*1000);
      // On live embeds the reported duration can lag the moving playhead by
      // minutes. Use it only for diagnostics; YouTube enforces its DVR window.
      if(!Number.isFinite(error)||Math.abs(error)>120){
        stable=0;status('native',Number.isFinite(error)?drift:null,anchor.watchers);return;
      }
      attempts=attempts.filter(t=>received-t<60000);
      if(land && received-land.at>=2400){
        // Learn keyframe landing and resume latency only if playback actually moved
        // away from its uncorrected path. An ignored seek supplies no calibration.
        const uncorrected=land.before+(received-land.at)/1000;
        const repeatedLanding=previousLanding!==null && Math.abs(previousLanding-error)<.8;
        if(Math.abs(current-uncorrected)>.75 || repeatedLanding){
          if(previousLanding!==null && error<-.42 && previousLanding<-.42)
            seekLead=Math.max(0,Math.min(5,land.lead-(error+previousLanding)/2));
          previousLanding=error;
        }
        probe.postSeekErrorMs=drift;land=null;
      }
      // Keep the successful initial DVR alignment path. Fine-rate and hold
      // corrections are reserved for residual drift after a real first seek.
      if(seekCount>=2 && trimRate(player,error,received)){
        stable=0;probe.correctionRate=rateControl.rate;
        status('adjusting',drift,anchor.watchers);return;
      }
      probe.correctionRate=1;
      const aligned=Math.abs(error)<=.35 && received-lastSeek>=2400;
      stable=aligned?stable+1:0;
      misses=Math.abs(error)>.42?misses+1:0;
      if(!aligned && attempts.length>=3){status('native',drift,anchor.watchers);return;}
      if((Math.abs(error)>.85||misses>=3) && received-lastSeek>=6500){
        attempts.push(received);lastSeek=received;stable=0;misses=0;last=null;
        if(seekCount>=2 && error>.45 && error<=10 && typeof player.pauseVideo==='function' && typeof player.playVideo==='function'){
          // Let the moving clock meet the already decoded frame. A backward
          // keyframe seek can turn a four-second lead into a five-second deficit.
          player.pauseVideo();
          hold={player,timer:setTimeout(finishHold,Math.max(100,error*1000-100))};
          probe.holdMs=Math.round(error*1000);status('adjusting',drift,anchor.watchers);return;
        }
        probe.seekSeconds=Math.max(0,desired+seekLead);
        seekCount++;
        land={at:received,before:current,lead:seekLead};
        player.seekTo(probe.seekSeconds,true);
        status('seeking',drift,anchor.watchers);return;
      }
      status(stable>=2?'following':'calibrating',drift,anchor.watchers,stable>=2,stable>=2&&anchor.roomAligned===true);
    }catch{if(epoch===generation){stable=0;status('native');}}
    finally{if(epoch===generation)pending=false;}
  }
  function setPeer(next){
    next=allowed&&typeof next==='string'&&next?next:null;
    if(next===peer)return;
    sendLeave();clearInterval(timer);timer=null;epoch++;pending=false;
    peer=next;reset();status('idle');
    if(!peer)return;
    run=crypto.randomUUID();void tick();timer=setInterval(tick,1200);
  }
  const onHide=()=>{if(document.hidden){sendLeave();finishHold();restoreRate();last=null;stable=0;status('idle');}else void tick();};
  if(allowed)document.addEventListener('visibilitychange',onHide);
  window.addEventListener('pagehide',()=>setPeer(null),{once:true});
  return {setPeer,close(){setPeer(null);document.removeEventListener('visibilitychange',onHide);}};
};
