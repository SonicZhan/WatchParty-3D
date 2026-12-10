'use strict';

function createWatchControls(room, officialFrame, broadcast = null, syncedVideo = null) {
  const byId = id => document.getElementById(id);
  const dialog = byId('watch-sync-dialog');
  const menu = byId('watch-sync-menu');
  const stage = byId('stage');
  const names = {zh:'B站官流 · 玩机器解说', 'zh-official':'B站官流 · 原声', en:'PGL 英语赛事台', huya:'虎牙 DANK1NG', bili1883358196:'B站 CS-advent', custom:'自定义直播源'};
  const playerUrl = new URL(officialFrame.dataset.src, document.baseURI);
  let channel, customStream = null, customSignature = '', dvrState, directAudible = false, muted = true;
  let screenShareActive = false, savedChannel = null, savedCustom = null;
  let matchVolume = window.cinemaSettings?.get().matchVolume ?? 10;
  function send(type, data = {}) {
    officialFrame.contentWindow?.postMessage({type,...data},location.origin);
  }
  function syncScreenShareAudio() {
    if (!syncedVideo) return;
    const vol = Math.max(0, Math.min(1, matchVolume / 100));
    syncedVideo.volume = vol;
    syncedVideo.muted = muted || vol <= 0 || syncedVideo.dataset.localPreview === '1';
  }
  function syncPlayer() {
    send('cinema-volume',{value:matchVolume});
    send('cinema-programme-session',{peerId:room.selfId || null});
    send('cinema-audio-enabled',{enabled:!muted && !screenShareActive});
    syncScreenShareAudio();
  }
  officialFrame.addEventListener('load',syncPlayer);
  function updateInfo() {
    if (screenShareActive) {
      menu.textContent = '屏幕共享中';
      return;
    }
    menu.textContent = dvrState?.roomAligned ? '官播进度已对齐' : '同步观赛';
    if (!channel) return;
    const channelLabel = channel === 'custom' && customStream?.label ? customStream.label : names[channel];
    byId('sync-info').textContent = '房间频道：' + channelLabel +
      '。管理员切台后，所有观众会自动跟随，画面由各自的浏览器直连。' +
      (dvrState?.roomAligned ? '当前英语官播进度已对齐。' : '');
  }
  function tune(next, nextCustom = null) {
    if (!Object.hasOwn(names,next)) return;
    savedChannel = next;
    savedCustom = next === 'custom' ? nextCustom : null;
    if (screenShareActive) return;
    const sig = next === 'custom' && nextCustom ? JSON.stringify(nextCustom) : '';
    if (next === channel && sig === customSignature) return;
    channel = next;
    customStream = next === 'custom' ? nextCustom : null;
    customSignature = sig;
    dvrState = null;
    directAudible = false;
    playerUrl.searchParams.set('lang',channel);
    playerUrl.searchParams.set('roomChannel','1');
    if (channel === 'custom' && customStream) {
      playerUrl.searchParams.set('customType', customStream.type);
      playerUrl.searchParams.set('customUrl', customStream.url);
      playerUrl.searchParams.set('customLabel', customStream.label || names.custom);
    } else {
      playerUrl.searchParams.delete('customType');
      playerUrl.searchParams.delete('customUrl');
      playerUrl.searchParams.delete('customLabel');
    }
    byId('station-name').textContent = channel === 'custom' && customStream?.label ? customStream.label : names[channel];
    byId('station-info').textContent = '正在连接';
    officialFrame.src = playerUrl.href;
    updateInfo();
  }
  function setScreenShareActive(active, state = null) {
    const next = Boolean(active);
    if (next === screenShareActive) {
      if (next && state) {
        const who = state.sharerName || (state.isHost ? '房主' : '观众');
        byId('station-name').textContent = who + ' 的屏幕共享';
        byId('station-info').textContent = (state.transport === 'relay' ? '服务器中继' : 'P2P 直连') +
          ' · 上限 ' + Number(state.maxBitrateMbps || 2.5).toFixed(1) + ' Mbps';
      }
      return;
    }
    screenShareActive = next;
    stage?.classList.toggle('shared-match', next);
    if (next) {
      send('cinema-audio-enabled', {enabled:false});
      if (officialFrame.src !== 'about:blank') officialFrame.src = 'about:blank';
      if (syncedVideo) {
        syncedVideo.hidden = false;
        broadcast?.setMedia?.(syncedVideo);
        syncScreenShareAudio();
      }
      const who = state?.sharerName || (state?.isHost ? '房主' : '观众');
      byId('station-name').textContent = who + ' 的屏幕共享';
      byId('station-info').textContent = (state?.transport === 'relay' ? '服务器中继' : 'P2P 直连') +
        ' · 上限 ' + Number(state?.maxBitrateMbps || 2.5).toFixed(1) + ' Mbps';
      byId('sync-info').textContent = `当前正在观看 ${who} 的实时屏幕共享。点击左侧切换/打开声音即可收听共享声音。`;
    } else {
      if (syncedVideo) {
        syncedVideo.hidden = true;
        syncedVideo.pause();
        syncedVideo.srcObject = null;
        syncedVideo.removeAttribute('src');
        delete syncedVideo.dataset.localPreview;
      }
      broadcast?.setMedia?.(officialFrame);
      const restoreChannel = savedChannel || window.cinemaRoomChannel || 'zh';
      const restoreCustom = savedCustom || window.cinemaCustomStream || null;
      channel = null;
      customSignature = '';
      tune(restoreChannel, restoreCustom);
    }
    updateInfo();
  }
  window.addEventListener('cinema-screen-stats', e => {
    if (!screenShareActive || !e.detail?.width || !e.detail?.height) return;
    const s = e.detail;
    const mbps = s.kbps ? (s.kbps / 1000).toFixed(1) + ' Mbps' : '';
    const parts = [
      `${s.width}×${s.height}`,
      s.fps ? `${s.fps}fps` : '',
      mbps,
      s.codec || '',
    ].filter(Boolean);
    if (parts.length) byId('station-info').textContent = parts.join(' · ');
  });
  window.addEventListener('cinema-room-channel', e => tune(e.detail?.channel, e.detail?.customStream || null));
  if (window.cinemaRoomChannel) tune(window.cinemaRoomChannel, window.cinemaCustomStream || null);
  // The standalone preview has no room service. A later welcome still takes precedence.
  setTimeout(() => { if (!channel && !screenShareActive) tune('zh'); }, 1500);
  window.addEventListener('message',e => {
    if (e.source !== officialFrame.contentWindow || e.origin !== location.origin || screenShareActive) return;
    if (e.data?.type === 'cinema-ready') {
      directAudible = false;
      syncPlayer();
    } else if (e.data?.type === 'cinema-audible') directAudible = true;
    else if (e.data?.type === 'cinema-dvr' && channel === 'en') {
      dvrState = e.data.state;
      updateInfo();
    } else if (e.data?.type === 'cinema-source') {
      const provider = e.data.provider === 'pgl' ? 'en' : e.data.provider;
      if (provider !== channel) return;
      byId('station-name').textContent = e.data.label;
      byId('station-info').textContent = e.data.detail;
    }
  });
  window.cinemaSettings?.subscribe(s => {
    if (s.matchVolume === matchVolume) return;
    matchVolume = s.matchVolume;
    send('cinema-volume',{value:matchVolume});
    syncScreenShareAudio();
  });
  function soundLabels() {
    const label = muted ? '开启比赛声音' : '关闭比赛声音';
    byId('sync-sound').textContent = byId('sync-focus-sound').textContent = label;
  }
  let interacted = false;
  for (const name of ['click','keydown']) window.addEventListener(name,event => {
    if (!event.isTrusted || event.repeat) return;
    if (!interacted) {
      interacted = true;
      if (event.target === byId('sync-sound') || event.target === byId('sync-focus-sound')) return;
      muted = false;
      soundLabels();
      syncScreenShareAudio();
    }
    if (!muted && !directAudible && !screenShareActive) send('cinema-activate');
    if (screenShareActive && syncedVideo && !syncedVideo.paused) syncScreenShareAudio();
  },true);
  byId('sync-sound').onclick = byId('sync-focus-sound').onclick = () => {
    muted = !muted;
    directAudible = false;
    send('cinema-audio-enabled',{enabled:!muted && !screenShareActive});
    syncScreenShareAudio();
    if (screenShareActive && syncedVideo) syncedVideo.play().catch(() => {});
    soundLabels();
  };
  menu.addEventListener('click',() => {
    if (document.pointerLockElement) document.exitPointerLock();
    room.voice.setPtt(false);
    window.dispatchEvent(new Event('room-panel-open'));
    updateInfo();
    if (!dialog.open) dialog.showModal();
  });
  byId('sync-close').onclick = () => dialog.close();
  soundLabels();
  return {
    connect() { send('cinema-programme-session',{peerId:room.selfId}); },
    disconnect() {
      setScreenShareActive(false);
      send('cinema-programme-session',{peerId:null});
      if (dialog.open) dialog.close();
    },
    setScreenShareActive,
  };
}
