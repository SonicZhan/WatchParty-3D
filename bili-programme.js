'use strict';

// The signed URL is issued to this viewer. Keep it in this page for its lifetime.
window.createBiliProgramme = function createBiliProgramme({stage, status, announce, confirmSound, volume, roomPlayback = true}) {
  const origin = 'https://www.bilibili.com';
  const title = 'B站官流 · 玩机器解说';
  const roomId = '21622811';
  let frame, video, hls, commentary, peer, lastStatus, poll, acquiring, refresh, watchdog;
  let phase = 'source', blended = false, requestedHD = false, closed = false;
  let audioRoute = roomPlayback ? 'checking' : 'official';
  let sessionVersion = 0;
  let retryAt = 0, failures = 0, lastCycle = 0, lastMessage = '', sourceOnline = true;
  const requests = new AbortController();
  function publish() {
    let detail = '正在确认玩机器开播状态';
    if (audioRoute === 'official') detail = '官播原声';
    if (audioRoute === 'commentary') detail = phase === 'synced' ? '玩机器 · 解说已对齐' : '等待玩机器解说对齐';
    const quality = video?.videoHeight;
    const text = quality ? quality + 'p · ' + detail : detail;
    if (lastMessage !== text) { lastMessage = text; announce(title, text); }
  }
  function command(type, value) {
    frame?.contentWindow?.postMessage('setPlayer-' + JSON.stringify({type,value}), origin);
  }
  function applyVolume() {
    const level = Math.max(0, Math.min(1, volume()));
    if (video) {
      video.volume = level;
      video.muted = !video.dataset.playing || !level || audioRoute !== 'official' || blended;
    }
    if (frame) command('changeVolume', {volume:audioRoute === 'official' ? level * 100 : 0});
    commentary?.setVolume?.();
  }
  function setPhase(next) { phase = next; publish(); }
  function sameVideoTimeline(from, to) {
    const fragments = hls?.levels?.[hls.currentLevel]?.details?.fragments;
    if (!fragments || !video) return false;
    const at = time => fragments.find(f => f.start <= time && time < f.start + f.duration);
    const a = at(from), b = at(to);
    if (!a || !b || !Number.isInteger(a.cc) || a.cc !== b.cc) return false;
    const ranges = video.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= Math.min(from, to) && Math.max(from, to) <= ranges.end(i)) return true;
    }
    return false;
  }
  function setBlend(on) {
    blended = on;
    applyVolume();
    if (on && volume() > 0) confirmSound();
  }
  function discardMedia() {
    clearTimeout(watchdog);
    commentary?.close(); commentary = null;
    hls?.destroy(); hls = null;
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); video = null; }
    blended = false; phase = 'source';
  }
  function recover() {
    if (closed || !video) return;
    failures++;
    retryAt = Date.now() + Math.min(120000, 5000 * 2 ** Math.min(5, failures - 1));
    discardMedia();
    if (!frame) openFrame();
    else { frame.style.visibility = ''; applyVolume(); }
    publish();
  }
  function tryDirect(address) {
    if (closed || video || !address || Date.now() < retryAt) return;
    let url;
    try { url = new URL(address); } catch { return; }
    if (url.protocol !== 'https:' || !/\.m3u8$/i.test(url.pathname)) return;
    const el = document.createElement('video');
    const useHls = Boolean(window.Hls?.isSupported());
    if (!useHls && !el.canPlayType('application/vnd.apple.mpegurl')) return;
    video = el;
    el.playsInline = true; el.muted = true; el.crossOrigin = 'anonymous';
    el.style.cssText = 'position:absolute;inset:0;visibility:hidden;object-fit:contain;background:#000';
    stage.append(el);
    el.addEventListener('error', () => { if (video === el) recover(); });
    el.addEventListener('ended', () => { if (video === el) recover(); });
    el.addEventListener('resize', publish);
    el.addEventListener('playing', () => {
      if (el !== video || closed) return;
      clearTimeout(watchdog);
      if (!el.dataset.playing) {
        frame?.remove(); frame = null; clearTimeout(refresh);
        el.dataset.playing = '1'; el.style.visibility = ''; status.textContent = '';
        if (window.createBiliCommentary) {
          commentary = window.createBiliCommentary({video:el,onState:setPhase,onBlend:setBlend,
            getVolume:volume,hlsClass:window.Hls,sameVideoTimeline});
          commentary.update(lastStatus);
          if (volume() > 0) commentary.activate();
        }
      }
      applyVolume(); publish();
      if (!el.muted && !el.paused) confirmSound();
    });
    watchdog = setTimeout(recover, 15000);
    if (useHls) {
      hls = new Hls({enableWorker:true, backBufferLength:110, maxBufferLength:24,
        liveSyncDurationCount:4, liveMaxLatencyDurationCount:Infinity});
      hls.on(Hls.Events.ERROR, (_event,data) => { if (el === video && data.fatal) recover(); });
      hls.attachMedia(el); hls.loadSource(url.href);
    } else el.src = url.href;
    el.play().catch(() => { if (video === el && !el.dataset.playing) recover(); });
  }
  // Some sessions supply the HLS only on a later playing event. Keep the native
  // picture while acquiring and never periodically interrupt a working player.
  function requestAddress() {
    if (!frame || !requestedHD || video || !sourceOnline || closed || Date.now() < retryAt || Date.now()-lastCycle < 90000) return;
    lastCycle = Date.now();
    const current = frame;
    command('play', false);
    clearTimeout(refresh);
    refresh = setTimeout(() => { if (frame === current) command('play', true); }, 320);
  }
  function openFrame() {
    if (closed) return;
    requestedHD = false; sourceOnline = true;
    frame?.remove(); frame = document.createElement('iframe');
    frame.title = title;
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    const params = new URLSearchParams({cid:roomId,danmaku:'1',enableCtrlUI:'0',
      sendpanel:'0',send:'0',entrance:'0',recommend:'0',enableAutoPlayTips:'0',mute:audioRoute === 'official' && volume() > 0 ? '0' : '1'});
    frame.src = origin + '/blackboard/live/live-activity-player.html?' + params;
    frame.addEventListener('load', applyVolume);
    stage.append(frame); status.textContent = '正在连接 B站官流（玩机器解说）…';
    publish();
  }
  function message(e) {
    if (!frame || e.source !== frame.contentWindow || e.origin !== origin ||
        typeof e.data !== 'string' || !e.data.startsWith('playerOperation-')) return;
    let op;
    try { op = JSON.parse(e.data.slice('playerOperation-'.length)); } catch { return; }
    if (op.type === 'playing') {
      sourceOnline = true; status.textContent = ''; applyVolume();
      if (!requestedHD) { requestedHD = true; command('switchQuality', '10000'); }
      tryDirect(op.value?.playurl);
      if (!video && !acquiring) acquiring = setTimeout(() => { acquiring = null; requestAddress(); }, peer ? 1200 : 4500);
    } else if (op.type === 'liveStateChange' && op.value?.status === 0) {
      sourceOnline = false; status.textContent = 'B站官流已下播';
    } else if (op.type === 'NotAutoPlay') status.textContent = '点击影厅开始观赛';
    else if (op.type === 'volumeChange' && audioRoute === 'official' && volume() > 0 && op.value?.disabled === false && op.value.value > 0) confirmSound();
  }
  async function check(version) {
    try {
      const r = await fetch('/api/commentary/status', {cache:'no-store',signal:AbortSignal.any([requests.signal,AbortSignal.timeout(6500)])});
      if (!r.ok) throw Error();
      const s = await r.json();
      if (version !== sessionVersion || closed) return;
      const previousRoute = audioRoute;
      if (s.online === true || s.state === 'live') audioRoute = 'commentary';
      else if (s.state === 'offline') audioRoute = 'official';
      lastStatus = s;
      if (audioRoute !== previousRoute && audioRoute === 'commentary') applyVolume();
      // A failed status lookup cannot establish that the streamer went offline.
      // The commentary controller expires stale audio on its own clock.
      if (s.state !== 'unavailable' && s.state !== 'checking') commentary?.update(s);
      if (audioRoute !== previousRoute && audioRoute === 'official') applyVolume();
      publish();
      if (frame && s.state === 'live') requestAddress();
    } catch { /* Preserve the selected audio source until the next room status. */ }
    if (version === sessionVersion && !closed) poll = setTimeout(() => check(version), audioRoute === 'official' ? 12000 : 2500);
  }
  function setPeer(id) {
    if (id === peer) return;
    clearTimeout(poll); peer = id; sessionVersion++; lastStatus = null;
    audioRoute = (id || roomPlayback) ? 'checking' : 'official';
    commentary?.update(null); applyVolume(); publish();
    if (id) void check(sessionVersion);
  }
  function activate() {
    applyVolume(); commentary?.activate();
    if (video) video.play().catch(() => {});
    else command('play', true);
  }
  function close() {
    closed = true; requests.abort(); clearTimeout(poll); clearTimeout(acquiring); clearTimeout(refresh);
    window.removeEventListener('message',message);
    discardMedia(); frame?.remove(); frame = null;
  }
  window.addEventListener('message',message); openFrame();
  return {setPeer,activate,applyVolume,close};
};
