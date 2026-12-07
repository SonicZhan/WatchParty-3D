'use strict';

function createWatchControls(room, officialFrame) {
  const byId = id => document.getElementById(id);
  const dialog = byId('watch-sync-dialog');
  const menu = byId('watch-sync-menu');
  const names = {zh:'B站赛事主台', en:'PGL 英语赛事台', huya:'虎牙 DANK1NG', bili1883358196:'B站 CS-advent', custom:'自定义直播源'};
  const playerUrl = new URL(officialFrame.dataset.src, document.baseURI);
  let channel, customStream = null, customSignature = '', dvrState, directAudible = false, muted = true;
  let matchVolume = window.cinemaSettings?.get().matchVolume ?? 65;
  function send(type, data = {}) {
    officialFrame.contentWindow?.postMessage({type,...data},location.origin);
  }
  function syncPlayer() {
    send('cinema-volume',{value:matchVolume});
    send('cinema-programme-session',{peerId:room.selfId || null});
    send('cinema-audio-enabled',{enabled:!muted});
  }
  officialFrame.addEventListener('load',syncPlayer);
  function updateInfo() {
    menu.textContent = dvrState?.roomAligned ? '官播进度已对齐' : '同步观赛';
    if (!channel) return;
    const channelLabel = channel === 'custom' && customStream?.label ? customStream.label : names[channel];
    byId('sync-info').textContent = '房间频道：' + channelLabel +
      '。管理员切台后，所有观众会自动跟随，画面由各自的浏览器直连。' +
      (dvrState?.roomAligned ? '当前英语官播进度已对齐。' : '');
  }
  function tune(next, nextCustom = null) {
    if (!Object.hasOwn(names,next)) return;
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
  window.addEventListener('cinema-room-channel', e => tune(e.detail?.channel, e.detail?.customStream || null));
  if (window.cinemaRoomChannel) tune(window.cinemaRoomChannel, window.cinemaCustomStream || null);
  // The standalone preview has no room service. A later welcome still takes precedence.
  setTimeout(() => { if (!channel) tune('zh'); }, 1500);
  window.addEventListener('message',e => {
    if (e.source !== officialFrame.contentWindow || e.origin !== location.origin) return;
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
    }
    if (!muted && !directAudible) send('cinema-activate');
  },true);
  byId('sync-sound').onclick = byId('sync-focus-sound').onclick = () => {
    muted = !muted;
    directAudible = false;
    send('cinema-audio-enabled',{enabled:!muted});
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
      send('cinema-programme-session',{peerId:null});
      if (dialog.open) dialog.close();
    },
  };
}
