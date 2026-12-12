'use strict';
(() => {
  const stage = document.getElementById('player');
  const status = document.getElementById('status');
  const embedded = parent !== window;
  const token = location.hash.slice(1);
  if (!embedded && /^[a-zA-Z0-9-]{16,80}$/.test(token)) {
    navigator.mediaDevices?.setCaptureHandleConfig?.({handle:token, exposeOrigin:true, permittedOrigins:[location.origin]});
  }

  // Preserve the native player viewport even when the cinema projects it into a small screen.
  function fit() {
    const physicalWidth = Math.min(screen.width * devicePixelRatio, screen.height * devicePixelRatio * 16/9);
    const width = Math.max(1920, Math.min(3840, Math.round(physicalWidth)));
    const height = width * 9/16;
    stage.style.width = width+'px';
    stage.style.height = height+'px';
    stage.style.transform = 'translate(-50%,-50%) scale('+Math.min(innerWidth/width,innerHeight/height)+')';
  }
  fit();
  addEventListener('resize',fit);

  let provider, youtube, ready = false, bili, huya, customCtrl, startup, activeVideoId, peerId;
  const lookup = new AbortController();
  const decoderRetries = [];
  let wantsSound = !embedded && Boolean(token);
  let matchVolume = wantsSound ? 100 : 10;
  if (embedded && document.referrer) {
    try {
      if (new URL(document.referrer).origin === location.origin) {
        matchVolume = parent.cinemaSettings?.get().matchVolume ?? 10;
      }
    } catch {}
  }
  const dvr=window.createProgrammeClock?.({
    getPlayer:()=>provider==='pgl' && ready ? youtube : null,
    getVideoId:()=>ready && provider==='pgl' ? activeVideoId : null,
    onStatus:s=>{if(embedded)parent.postMessage({type:'cinema-dvr',state:s},location.origin);}
  });
  function announce(label,detail,reason) {
    if (embedded) parent.postMessage({type:'cinema-source',provider,label,detail,reason},location.origin);
  }
  function confirmSound() {
    if(embedded)parent.postMessage({type:'cinema-audible'},location.origin);
  }
  function applyVolume() {
    if (provider==='pgl' && ready) {
      youtube.setVolume(matchVolume);
      if (wantsSound && matchVolume>0) youtube.unMute();
      else youtube.mute();
    } else (huya || bili || customCtrl)?.applyVolume();
  }
  function applySound() {
    applyVolume();
    if (provider==='pgl' && ready) {
      if (youtube.getPlayerState()!==1) youtube.playVideo();
      else if(wantsSound && !youtube.isMuted())confirmSound();
    } else if (wantsSound) (huya || bili || customCtrl)?.activate();
  }
  function activate() {
    wantsSound = true;
    applySound();
  }
  function openBiliRoom(roomCid = '1883358196', title = 'B站 CS-advent') {
    const origin = 'https://www.bilibili.com';
    let requestedHD = false;
    const frame = document.createElement('iframe');
    frame.title = title;
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const params = new URLSearchParams({cid:String(roomCid),danmaku:'1',enableCtrlUI:'0',
      sendpanel:'0',send:'0',entrance:'0',recommend:'0',enableAutoPlayTips:'0',mute:'1'});
    frame.src = origin + '/blackboard/live/live-activity-player.html?' + params;
    function command(type, value) {
      frame.contentWindow?.postMessage('setPlayer-' + JSON.stringify({type,value}), origin);
    }
    function syncVolume() {
      command('changeVolume',{volume:wantsSound ? matchVolume : 0});
    }
    function configure() {
      command('setDanmaku',{display:true,density:25,area:25,opacity:75});
      syncVolume();
    }
    function message(e) {
      if (e.source !== frame.contentWindow || e.origin !== origin ||
          typeof e.data !== 'string' || !e.data.startsWith('playerOperation-')) return;
      let op;
      try { op = JSON.parse(e.data.slice('playerOperation-'.length)); } catch { return; }
      if (op.type === 'playing') {
        if (!requestedHD) {
          requestedHD = true;
          command('switchQuality', '10000');
        }
        configure();
        status.textContent = '';
        announce(title,'直播间原声 · 弹幕');
      } else if (op.type === 'liveStateChange' && op.value?.status === 0) {
        status.textContent = title + '已下播';
        announce(title,'已下播');
      } else if (op.type === 'NotAutoPlay') {
        status.textContent = '点击影厅开始播放';
      } else if (op.type === 'volumeChange' && wantsSound && matchVolume > 0 &&
          op.value?.disabled === false && op.value.value > 0) confirmSound();
    }
    frame.addEventListener('load',configure);
    window.addEventListener('message',message);
    status.textContent = '正在连接 ' + title + '…';
    announce(title,'正在连接');
    stage.append(frame);
    return {
      applyVolume:syncVolume,
      activate(){ command('play',true); syncVolume(); },
      close(){ window.removeEventListener('message',message); frame.remove(); }
    };
  }
  function openBiliServerOrFrame(roomCid, title) {
    if (embedded && window.createBiliAdvent) {
      return window.createBiliAdvent({
        stage,
        status,
        announce,
        confirmSound,
        volume: () => wantsSound ? matchVolume / 100 : 0,
        apiUrl: '/api/bili-stream?room=' + encodeURIComponent(roomCid),
        danmuUrl: null,
        title,
        fallback: () => openBiliRoom(roomCid, title)
      });
    }
    return openBiliRoom(roomCid, title);
  }
  function parseSafeStreamUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
    let parsed;
    try { parsed = new URL(trimmed); } catch { return null; }
    if (parsed.username || parsed.password) return null;
    const isLocalHttp = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (parsed.protocol !== 'https:' && !isLocalHttp) return null;
    return parsed;
  }
  function openCustomStream({type, url, label}) {
    const title = label || '自定义直播源';
    if (type === 'bili' && /^[0-9]{1,12}$/.test(url || '')) {
      return openBiliServerOrFrame(url, title);
    }
    if (type === 'huya' && /^[a-zA-Z0-9_-]{1,32}$/.test(url || '')) {
      return window.createHuyaProgramme({
        stage,
        status,
        announce,
        confirmSound,
        volume: () => wantsSound ? matchVolume / 100 : 0,
        apiUrl: '/api/huya-stream?room=' + encodeURIComponent(url),
        danmuUrl: null,
        roomId: url,
        title
      });
    }
    const parsed = parseSafeStreamUrl(url);
    if (!parsed) {
      status.textContent = '自定义直播链接无效';
      announce(title, '链接无效');
      return null;
    }
    const safeUrl = parsed.href;
    if (type === 'iframe') {
      const frame = document.createElement('iframe');
      frame.title = title;
      frame.sandbox = 'allow-scripts allow-same-origin allow-presentation';
      frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.src = safeUrl;
      frame.addEventListener('load', () => {
        status.textContent = '';
        announce(title, '网页嵌入播放');
      });
      status.textContent = '正在加载 ' + title + '…';
      announce(title, '正在连接');
      stage.append(frame);
      return {
        applyVolume() {},
        activate() {},
        close() { frame.remove(); }
      };
    }
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.controls = false;
    video.muted = !wantsSound || matchVolume <= 0;
    video.volume = matchVolume / 100;
    let hls = null, flv = null;
    const syncVolume = () => {
      const vol = wantsSound ? matchVolume / 100 : 0;
      video.volume = vol;
      video.muted = !wantsSound || vol <= 0;
      if (!video.paused && wantsSound && vol > 0) confirmSound();
    };
    const onPlay = () => {
      status.textContent = '';
      announce(title, type === 'flv' ? 'FLV 自定义流' : 'HLS 自定义流');
      if (wantsSound && matchVolume > 0 && !video.muted) confirmSound();
    };
    video.addEventListener('playing', onPlay);
    video.addEventListener('error', () => {
      status.textContent = title + ' 暂时无法播放';
      announce(title, '连接失败');
    });
    status.textContent = '正在连接 ' + title + '…';
    announce(title, '正在连接');
    stage.append(video);
    if (type === 'flv' && window.flvjs?.isSupported()) {
      flv = window.flvjs.createPlayer({type:'flv', isLive:true, url: safeUrl, cors:true, withCredentials:false});
      flv.on(window.flvjs.Events.ERROR, () => { status.textContent = title + ' 播放出错'; });
      flv.attachMediaElement(video);
      flv.load();
      video.play().catch(() => { status.textContent = '点击影厅开始播放'; });
    } else if (type === 'hls' && window.Hls?.isSupported()) {
      hls = new window.Hls({lowLatencyMode:true, backBufferLength:30});
      hls.on(window.Hls.Events.ERROR, (_e, data) => {
        if (data?.fatal) status.textContent = title + ' 播放出错';
      });
      hls.loadSource(safeUrl);
      hls.attachMedia(video);
      video.play().catch(() => { status.textContent = '点击影厅开始播放'; });
    } else if (type === 'hls' && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = safeUrl;
      video.play().catch(() => { status.textContent = '点击影厅开始播放'; });
    } else {
      status.textContent = '当前浏览器不支持该自定义流格式';
      announce(title, '格式不支持');
    }
    return {
      applyVolume: syncVolume,
      activate() { syncVolume(); video.play().catch(() => {}); },
      close() {
        hls?.destroy();
        flv?.destroy();
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.remove();
      }
    };
  }
  function chooseChinese(reason='language') {
    if (provider==='bili1883358196' || provider==='zh-official') return;
    if (provider==='pgl' && new URLSearchParams(location.search).get('roomChannel')==='1') {
      if (reason==='language') return;
      clearTimeout(startup);
      ready=false;
      const oldPlayer=youtube;
      youtube=null;
      provider='pgl-unavailable';
      lookup.abort();
      oldPlayer?.destroy();
      stage.replaceChildren();
      status.textContent='PGL 英语赛事台暂时无法播放，可点击「重载直播」重试';
      if (embedded) parent.postMessage({type:'cinema-source',provider:'pgl',label:'PGL 英语赛事台',detail:'当前不可用'},location.origin);
      return;
    }
    if (provider==='pgl-unavailable') return;
    if (provider==='zh') return;
    provider='zh';
    lookup.abort();
    clearTimeout(startup);
    youtube?.destroy();
    huya?.close();
    huya=null;
    ready=false;
    stage.replaceChildren();
    dvr?.setPeer(null);
    bili=window.createBiliProgramme({stage,status,announce:(name,detail)=>announce(name,detail,reason),
      confirmSound,volume:()=>wantsSound ? matchVolume/100 : 0,roomPlayback:embedded});
    bili.setPeer(peerId || null);
  }
  async function connectPgl() {
    provider='pgl';
    announce('PGL 赛事台','英文解说');
    let id;
    try {
      const response=await fetch('/api/programme',{signal:AbortSignal.timeout(3500)});
      if(response.ok)id=(await response.json()).videoId;
    } catch { /* The static preview also works during the scheduled match. */ }
    if(provider!=='pgl')return;
    // The venue's server cannot always reach the channel page. Expire this confirmed match
    // at the end of its session; subsequent days are discovered through the live playlist.
    const now=Date.now();
    if(!id && now>=Date.parse('2026-12-04T20:00:00+08:00') && now<Date.parse('2026-12-05T02:00:00+08:00'))id='CQk4I9M1Fiw';
    const usePlaylist=!/^[\w-]{11}$/.test(id||'');
    const frame=document.createElement('iframe');
    frame.title='PGL · 英语赛事直播';
    frame.allow='autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.referrerPolicy='strict-origin-when-cross-origin';
    const url=new URL('https://www.youtube.com/embed/'+(usePlaylist?'videoseries':id));
    url.search=new URLSearchParams({enablejsapi:'1',origin:location.origin,
      playsinline:'1',controls:'0',disablekb:'1',autoplay:usePlaylist?'0':'1',mute:'1'}).toString();
    if(usePlaylist){
      frame.style.visibility='hidden';
      url.searchParams.set('list','UULV5jpxDZx4yoBo324pMQ91Ww');
    }
    frame.src=url.href;
    stage.append(frame);
    window.onYouTubeIframeAPIReady=()=>{
      if (provider!=='pgl') return;
      function openMatch(matchFrame, videoId) {
        activeVideoId=videoId;
        clearTimeout(startup);
        startup=setTimeout(()=>{
          if(provider==='pgl' && (!ready || youtube.getPlayerState()!==1))chooseChinese('startup-timeout');
        },25000);
        youtube=new YT.Player(matchFrame,{events:{
        onReady:()=>{if(provider==='pgl'){ready=true;applySound();}},
        onStateChange:e=>{
          if(provider!=='pgl')return;
          if(e.data===YT.PlayerState.PLAYING){
            clearTimeout(startup);
            status.textContent='';
            if(wantsSound && !youtube.isMuted())confirmSound();
          }
          if(e.data===YT.PlayerState.ENDED)chooseChinese('programme-ended');
        },
        onPlaybackQualityChange:e=>{
          if(provider!=='pgl')return;
          const quality={highres:'超高清',hd2160:'2160p',hd1440:'1440p',hd1080:'1080p',hd720:'720p',large:'480p',medium:'360p',small:'240p',tiny:'144p'}[e.data];
          announce('PGL 赛事台',quality?'英文解说 · '+quality:'英文解说');
        },
        onError:e=>{
          if(e.target!==youtube || provider!=='pgl')return;
          const now=performance.now();
          while(decoderRetries.length && now-decoderRetries[0]>120000)decoderRetries.shift();
          if(e.data!==5 || decoderRetries.length>=3){chooseChinese('youtube-'+e.data);return;}
          // An HTML5 playback error can be local to one guest. Retry the same live
          // programme so their neighbour continues watching the same match and clock.
          decoderRetries.push(now);
          ready=false;
          const replacement=matchFrame.cloneNode(false);
          replacement.removeAttribute('id');
          youtube=null;
          e.target.destroy();
          clearTimeout(startup);
          status.textContent='正在恢复赛事主台…';
          startup=setTimeout(()=>{
            if(provider!=='pgl')return;
            stage.replaceChildren(replacement);
            openMatch(replacement,videoId);
          },750*decoderRetries.length);
        },
        onAutoplayBlocked:()=>{if(provider==='pgl'){clearTimeout(startup);status.textContent='点击影院画面继续播放';}}
        }});
      }
      if(!usePlaylist){openMatch(frame,id);return;}
      youtube=new YT.Player(frame,{events:{
        async onReady({target}){
          clearTimeout(startup);
          startup=setTimeout(()=>chooseChinese('playlist-timeout'),18000);
          const selected=await window.selectPglLiveFromPlaylist(target,{signal:lookup.signal}).catch(()=>null);
          if(provider!=='pgl' || target!==youtube)return;
          if(!selected){chooseChinese('no-live-main-stream');return;}
          const matchFrame=frame.cloneNode(false);
          matchFrame.removeAttribute('id');
          youtube=null;
          target.destroy();
          url.pathname='/embed/'+selected;
          url.searchParams.delete('list');
          url.searchParams.set('autoplay','1');
          matchFrame.src=url.href;
          matchFrame.style.visibility='';
          stage.replaceChildren(matchFrame);
          openMatch(matchFrame,selected);
        },
        onError:({target,data})=>{if(target===youtube && provider==='pgl')chooseChinese('playlist-'+data);}
      }});
    };
    const sdk=document.createElement('script');
    sdk.src='https://www.youtube.com/iframe_api';
    sdk.onerror=()=>chooseChinese('sdk-unavailable');
    document.head.append(sdk);
    startup=setTimeout(()=>chooseChinese('connection-timeout'),25000);
  }
  window.addEventListener('message',e=>{
    if (embedded && e.source===parent && e.origin===location.origin) {
      if(e.data?.type==='cinema-volume' && Number.isFinite(e.data.value)){
        matchVolume=Math.round(Math.min(100,Math.max(0,e.data.value))); applyVolume();
      }
      if(e.data?.type==='cinema-activate')activate();
      if(e.data?.type==='cinema-chinese')chooseChinese();
      if(e.data?.type==='cinema-audio-enabled'){
        wantsSound=Boolean(e.data.enabled);
        if(wantsSound)applySound();else applyVolume();
      }
      if(e.data?.type==='cinema-programme-session'){
        peerId=e.data.peerId||null;
        if(bili)bili.setPeer?.(peerId);else dvr?.setPeer(peerId);
      }
    }
  });
  for(const name of ['click','keydown'])window.addEventListener(name,activate,{capture:true});
  if(embedded){
    if(parent.navigator.userActivation?.hasBeenActive)wantsSound=true;
    parent.postMessage({type:'cinema-ready'},location.origin);
  }
  window.addEventListener('pagehide',()=>{bili?.close();huya?.close();customCtrl?.close();},{once:true});
  const qs=new URLSearchParams(location.search);
  const channel=qs.get('lang');
  if (channel==='en') connectPgl();
  else if (channel==='bili1883358196') {
    provider=channel;
    bili=window.createBiliAdvent({stage,status,announce,confirmSound,volume:()=>wantsSound ? matchVolume/100 : 0,fallback:openBiliRoom});
  }
  else if (channel==='zh-official') {
    provider=channel;
    bili=openBiliServerOrFrame('21622811','B站官流 · 原声');
  }
  else if (channel==='huya') {
    provider='huya';
    huya=window.createHuyaProgramme({stage,status,announce,confirmSound,volume:()=>wantsSound ? matchVolume/100 : 0});
  } else if (channel==='custom') {
    provider='custom';
    customCtrl=openCustomStream({
      type:qs.get('customType') || '',
      url:qs.get('customUrl') || '',
      label:qs.get('customLabel') || '自定义直播源'
    });
  } else chooseChinese();
})();
