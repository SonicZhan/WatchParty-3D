'use strict';
window.createBiliAdvent = function({
  stage, status, announce, confirmSound, volume, fallback,
  apiUrl = '/api/bili-advent',
  danmuUrl = '/api/bili-advent-danmu',
  title = 'B站 CS-advent'
}) {
  let video,hls,danmu,oldPlayer,closed=false,watchdog,request,refreshTimer;
  let enabled=Boolean(danmuUrl),failures=0;
  const toggle=document.createElement('button');toggle.type='button';toggle.textContent='关闭弹幕';
  toggle.style.cssText='position:absolute;right:14px;top:14px;z-index:3;padding:8px 14px;border:1px solid #ffffff40;border-radius:6px;background:#141619dc;color:white;font:16px sans-serif;cursor:pointer;opacity:.75';
  if(!danmuUrl) toggle.hidden=true;
  stage.append(toggle);
  function applyVolume(){if(video){const v=Math.max(0,Math.min(1,volume()));video.volume=v;video.muted=!v;}else oldPlayer?.applyVolume();}
  function remove(){clearTimeout(watchdog);danmu?.close();danmu=null;hls?.destroy();hls=null;if(video){video.pause();video.removeAttribute('src');video.load();video.remove();video=null;}}
  function useFallback(){if(closed||oldPlayer)return;remove();toggle.hidden=true;oldPlayer=fallback();}
  function attempt(){
    if(closed||oldPlayer)return;
    clearTimeout(refreshTimer);request?.abort();request=new AbortController();const current=request;
    const timeout=setTimeout(()=>current.abort(),9000);
    fetch(apiUrl,{credentials:'same-origin',cache:'no-store',signal:current.signal}).then(r=>r.ok?r.json():null).then(data=>{
      if(closed||current!==request)return;
      if(data?.state!=='live'||!data.url||!window.Hls?.isSupported())return useFallback();
      remove();const el=video=document.createElement('video');el.playsInline=true;el.muted=true;el.crossOrigin='anonymous';
      el.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000';stage.insertBefore(el,toggle);
      if(danmuUrl){
        danmu=window.createHuyaDanmu?.(stage,{sourceUrl:danmuUrl});
        danmu?.setEnabled(enabled);
      }
      const player=hls=new Hls({enableWorker:false,maxBufferLength:15,maxMaxBufferLength:30,backBufferLength:10});
      let started=false;
      const fail=()=>{if(closed||video!==el)return;remove();if(++failures>2)return useFallback();status.textContent='正在重新连接 ' + title + '…';refreshTimer=setTimeout(attempt,1200);};
      player.on(Hls.Events.ERROR,(_,d)=>{if(d.fatal)fail();});
      el.addEventListener('error',fail);el.addEventListener('ended',fail);
      el.addEventListener('playing',()=>{if(video!==el||!el.videoHeight)return;started=true;failures=0;clearTimeout(watchdog);el.dataset.playing='1';status.textContent='';applyVolume();announce(title,el.videoHeight+'p'+(danmuUrl?' · 弹幕':' · 服务端高清'));if(!el.muted&&el.volume>0)confirmSound();});
      el.addEventListener('waiting',()=>{if(started){clearTimeout(watchdog);watchdog=setTimeout(fail,15000);}});
      watchdog=setTimeout(fail,18000);player.attachMedia(el);player.loadSource(data.url);el.play().catch(fail);
    }).catch(()=>{if(!closed&&current===request)useFallback();}).finally(()=>clearTimeout(timeout));
  }
  toggle.onclick=()=>{if(!danmuUrl)return;enabled=!enabled;toggle.textContent=enabled?'关闭弹幕':'开启弹幕';danmu?.setEnabled(enabled);};
  attempt();return {applyVolume,activate(){applyVolume();if(video)video.play().catch(()=>{});else oldPlayer?.activate();},close(){closed=true;request?.abort();clearTimeout(refreshTimer);remove();oldPlayer?.close();toggle.remove();}};
};
