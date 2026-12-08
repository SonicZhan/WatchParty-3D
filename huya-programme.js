'use strict';

window.createHuyaProgramme = function ({stage, status, announce, volume, confirmSound, apiUrl = '/api/huya', danmuUrl = '/api/huya-danmu', roomId = '10188', title = 'DANK1NG · 虎牙 10188'}) {
  const origin = 'https://liveshare.huya.com';
  const label = title || ('虎牙 ' + roomId);
  const shortName = roomId === '10188' ? 'DANK1NG' : label;
  let latest, key, video, frame, watchdog, activeRequest, hls, flv, flvLoader, hideTimer, danmu;
  let danmuEnabled = true;
  let closed = false, preferChat = false, frameMuted, framePlaying = false;
  const failedUrls = new Set();
  let denied = false, exhausted = false, refreshedAfterFailure = false, directStopped = false;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.hidden = true;
  toggle.style.cssText = 'position:absolute;right:14px;top:14px;z-index:3;padding:8px 14px;border:1px solid #ffffff40;border-radius:6px;background:#141619dc;color:white;font:16px sans-serif;cursor:pointer;opacity:.75';
  stage.append(toggle);
  const danmuToggle = document.createElement('button');
  danmuToggle.type='button';
  danmuToggle.style.cssText='position:absolute;right:14px;top:14px;z-index:3;padding:8px 14px;border:1px solid #ffffff40;border-radius:6px;background:#141619dc;color:white;font:16px sans-serif;cursor:pointer;opacity:.75';
  stage.append(danmuToggle);
  function reveal() {
    toggle.style.opacity='.9';
    danmuToggle.style.opacity='.9';
    clearTimeout(hideTimer);
    hideTimer=setTimeout(()=>{
      if(document.activeElement!==toggle) toggle.style.opacity=frame || directStopped ? '.62' : '0';
      if(document.activeElement!==danmuToggle) danmuToggle.style.opacity='0';
    },2400);
  }
  stage.addEventListener('pointermove',reveal);
  stage.addEventListener('pointerdown',reveal);
  toggle.addEventListener('focus',reveal);
  toggle.addEventListener('blur',reveal);
  toggle.addEventListener('pointerenter',reveal);
  function showToggle() {
    toggle.hidden = true;
    danmuToggle.hidden = !danmu;
    danmuToggle.textContent = danmuEnabled ? '关闭弹幕' : '开启弹幕';
  }
  function canConnect(source) {
    return !failedUrls.has(source.url) && (source.expiresAt == null || source.expiresAt > Date.now()+5000);
  }
  function sources() {
    if (!Array.isArray(latest?.sources) || !['live','replay'].includes(latest?.state)) return [];
    const list=latest.sources.filter(s => typeof s?.url === 'string' && /^https:\/\//i.test(s.url) && canConnect(s));
    // Live quality 0 denotes original quality, and its dimensions can be unknown.
    return latest.state === 'live' ? list : list.sort((a,b) => (b.height-a.height) || (b.bitrate-a.bitrate));
  }
  function removeMedia() {
    clearTimeout(watchdog);
    danmu?.close();danmu=null;
    const old = video;
    video = null;
    hls?.destroy();
    hls = null;
    flv?.destroy();
    flv = null;
    if (old) {old.pause();old.removeAttribute('src');old.load();old.remove();}
    frame?.remove();
    frame = null;
    framePlaying = false;
  }
  function embed() {
    removeMedia();
    directStopped = false;
    frame = document.createElement('iframe');
    frame.title = label + '官方弹幕播放器';
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const params = new URLSearchParams({simple:'1', danmu:'1', hideActivity:'1'});
    frameMuted = volume() <= 0;
    if (frameMuted) params.set('mute','1');
    frame.src = origin + '/iframe/' + encodeURIComponent(roomId) + '?' + params;
    stage.insertBefore(frame,toggle);
    reveal();
    status.textContent = latest?.state === 'offline' ? (shortName + ' 当前未开播') : '';
    announce(label, latest?.state === 'offline' ? '未开播' : '虎牙官方播放器 · 原生弹幕');
    showToggle();
  }
  function stopDirect() {
    removeMedia();
    directStopped = true;
    const reason = denied || latest?.state === 'restricted' ? '虎牙限制了此次直连播放' : '虎牙高清直连暂时不可用';
    status.textContent = reason;
    announce(label,reason);
    showToggle();
    reveal();
  }
  function replayPosition() {
    if (latest?.state !== 'replay' || !Number.isFinite(latest.position) ||
        latest.position < 0 || !Number.isFinite(latest.asOf)) return null;
    const elapsed = (Date.now() - latest.asOf) / 1000;
    if (elapsed < -10 || elapsed > 120) return null;
    return latest.position + Math.max(0,elapsed);
  }
  function applyVolume() {
    if (video) {
      video.volume = Math.max(0,Math.min(1,Number(volume()) || 0));
      video.muted = video.volume === 0;
    } else if (frame && frameMuted !== (volume() <= 0)) {
      // Huya accepts volume commands only from its partner origins. Change the
      // startup mute state by replacing the iframe when crossing zero.
      embed();
    }
  }
  function loadFlv() {
    if (window.flvjs) return Promise.resolve(window.flvjs);
    return flvLoader ??= new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/flv-1.6.2.min.js';
      script.onload = () => resolve(window.flvjs);
      script.onerror = reject;
      document.head.append(script);
    });
  }
  function trySource(list, index) {
    removeMedia();
    while (index < list.length && !canConnect(list[index])) index++;
    if (index >= list.length || (latest.state === 'replay' && replayPosition() === null)) {
      exhausted = true;
      return latest.state === 'live' ? stopDirect() : embed();
    }
    directStopped = false;
    const source = list[index];
    const isFlv = source.format === 'flv' || /\.flv(?:$|[?#])/i.test(source.url);
    const el = document.createElement('video');
    video = el;
    el.playsInline = true;
    el.preload = 'auto';
    el.muted = true;
    el.crossOrigin='anonymous';
    el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:black';
    stage.insertBefore(el,toggle);
    if (latest.state==='live' && danmuUrl && window.createHuyaDanmu) {
      danmu=window.createHuyaDanmu(stage);danmu.setEnabled(danmuEnabled);
    }
    reveal();
    showToggle();
    let positioned = latest.state !== 'replay', playAttempt = 0, firstPlayedAt = null;
    function madeProgress() {
      return firstPlayedAt !== null && el.currentTime - firstPlayedAt >= 30;
    }
    function fail(httpStatus) {
      if (closed || video !== el) return;
      if ([401,403].includes(Number(httpStatus))) {
        denied = true;
        return stopDirect();
      }
      if (latest.state === 'live' && (madeProgress() ||
          (!refreshedAfterFailure && source.expiresAt != null && source.expiresAt <= Date.now()+5000))) {
        refreshedAfterFailure = true;
        removeMedia();
        status.textContent = '正在重新连接 ' + shortName + '…';
        void refresh(true);
        return;
      }
      failedUrls.add(source.url);
      trySource(list,index+1);
    }
    function arm() {clearTimeout(watchdog);watchdog = setTimeout(fail,14000);}
    function play() {
      const attempt = ++playAttempt;
      el.play().catch(error => {
        if (video !== el || attempt !== playAttempt || error.name === 'AbortError') return;
        if (error.name === 'NotAllowedError' && !el.muted) {
          el.muted = true;
          el.play().catch(fail);
        } else fail();
      });
    }
    el.addEventListener('loadedmetadata', () => {
      if (el !== video) return;
      if (latest.state === 'replay') {
        const target = replayPosition();
        if (target === null || !Number.isFinite(el.duration) || target >= el.duration-0.25) return fail();
        positioned = false;
        if (Math.abs(el.currentTime - target) > 0.25) {
          el.currentTime = target;
          return;
        }
        positioned = true;
      }
      applyVolume();
      play();
    });
    el.addEventListener('seeked', () => {
      if (el !== video) return;
      const expected = replayPosition();
      if (latest.state === 'replay' && (expected === null || Math.abs(el.currentTime-expected)>5)) return fail();
      positioned = true;
      applyVolume();
      play();
    });
    el.addEventListener('playing', () => {
      if (el !== video || !positioned || !el.videoHeight || el.seeking) return;
      firstPlayedAt ??= el.currentTime;
      clearTimeout(watchdog);
      el.dataset.playing = '1';
      status.textContent = '';
      announce(label, (latest.state === 'replay' ? '重播' : '直播')+' · '+el.videoHeight+'p');
      if (!el.muted && el.volume > 0) confirmSound();
    });
    el.addEventListener('error',fail);
    el.addEventListener('ended',() => {
      if (el!==video) return;
      if (latest.state==='live') fail();
      else {embed();void refresh();}
    });
    el.addEventListener('waiting',() => {if(el===video) arm();});
    arm();
    if (isFlv) {
      void loadFlv().then(library => {
        if (closed || el!==video) return;
        const live = latest.state==='live';
        if (!library?.isSupported() || (live && library.getFeatureList?.().mseLiveFlvPlayback === false)) return fail();
        flv = library.createPlayer({type:'flv',url:source.url,isLive:live,cors:true,withCredentials:false},
          {autoCleanupSourceBuffer:true});
        flv.on(library.Events.ERROR,(_type,_detail,info)=>fail(info?.code));
        flv.attachMediaElement(el);
        flv.load();
      }).catch(fail);
    } else if (/\.m3u8(?:$|[?#])/i.test(source.url) && window.Hls?.isSupported()) {
      hls = new window.Hls({enableWorker:false,startPosition:replayPosition() ?? -1,
        maxBufferLength:15,maxMaxBufferLength:30,backBufferLength:10});
      hls.on(window.Hls.Events.ERROR,(_,data)=>{
        const code = data.response?.code;
        if (data.fatal || code === 401 || code === 403) fail(code);
      });
      hls.attachMedia(el);hls.loadSource(source.url);
    } else el.src = source.url;
  }
  function message(event) {
    if (!frame || event.origin !== origin || event.source !== frame.contentWindow) return;
    let msg=event.data;
    try {if(typeof msg==='string') msg=JSON.parse(msg);} catch {return;}
    if (msg?.code === 'stateChange') {
      framePlaying = msg.data === 1;
      if (framePlaying) {
        frame.dataset.playing='1';
        status.textContent='';
      } else delete frame.dataset.playing;
    }
    if (msg?.code === 'volumeChange' && framePlaying && msg.data?.muted === false && Number(msg.data.volume)>0) confirmSound();
  }
  async function refresh(fresh = false) {
    if (closed || (activeRequest && !fresh)) return;
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    const timeout = setTimeout(()=>request.abort(),7000);
    try {
      const fetchUrl = fresh ? (apiUrl + (apiUrl.includes('?') ? '&fresh=1' : '?fresh=1')) : apiUrl;
      const response = await fetch(fetchUrl,{signal:request.signal,cache:'no-store',credentials:'same-origin'});
      if (!response.ok) throw Error('status unavailable');
      const info=await response.json();
      if (closed || activeRequest !== request) return;
      if (info.state === 'unknown' && (video || frame || directStopped)) return;
      const next = (info.state||'unknown')+'/'+(info.id||'');
      const wasAvailable = sources().length && (latest?.state !== 'replay' || replayPosition() !== null);
      latest = info;
      if (key !== next) {
        denied = false;
        exhausted = false;
        refreshedAfterFailure = false;
        failedUrls.clear();
      } else {
        const listed = new Set((info.sources || []).map(source=>source.url));
        for (const url of failedUrls) if (!listed.has(url)) failedUrls.delete(url);
      }
      const available = sources().length && (info.state !== 'replay' || replayPosition() !== null);
      if (next !== key || (!preferChat && !denied && (fresh || (!wasAvailable && available && (frame || directStopped) && !exhausted)))) {
        key = next;
        if (!preferChat && available) trySource(sources(),0);
        else if (!preferChat && ['live','restricted','unknown'].includes(info.state)) stopDirect();
        else embed();
      } else if (video?.dataset.playing && info.state === 'replay') {
        const target = replayPosition();
        if (target !== null && Math.abs(target-video.currentTime)>6 && target<video.duration-.25) video.currentTime=target;
      }
      showToggle();
    } catch {
      if (!closed && activeRequest === request && !frame && !video) stopDirect();
    } finally {
      clearTimeout(timeout);
      if(activeRequest === request) activeRequest = null;
    }
  }
  function activate() {
    applyVolume();
    if (video?.dataset.playing) video.play().then(()=>{if(video && !video.paused && !video.muted)confirmSound();}).catch(()=>{});
  }
  toggle.addEventListener('click', () => {
    if (frame) {
      preferChat=false;
      if (!denied) void refresh(true);
    } else {preferChat=true;embed();}
    reveal();
  });
  danmuToggle.addEventListener('click',()=>{danmuEnabled=!danmuEnabled;danmu?.setEnabled(danmuEnabled);showToggle();reveal();});
  window.addEventListener('message',message);
  status.textContent='正在连接 ' + shortName + '…';
  toggle.hidden=true;reveal();
  void refresh(true);
  const timer = setInterval(refresh,35000);
  return {activate,applyVolume,close() {
    closed=true;clearInterval(timer);clearTimeout(hideTimer);activeRequest?.abort();
    stage.removeEventListener('pointermove',reveal);
    stage.removeEventListener('pointerdown',reveal);
    window.removeEventListener('message',message);removeMedia();toggle.remove();danmuToggle.remove();
  }};
};
