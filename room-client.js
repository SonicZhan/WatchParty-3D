'use strict';
const wideNameCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\u3000-\u303f\ufe0f\uff01-\uff60\uffe0-\uffe6]/u;
const nameSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity:'grapheme'}) : null;

function fitHeadName(name) {
  const characters = nameSegmenter ? Array.from(nameSegmenter.segment(name), part => part.segment)
    : (name.match(/\P{Mark}\p{Mark}*|\p{Mark}+/gu) || []);
  let width = 0, prefix = '';
  for (const character of characters) {
    width += wideNameCharacter.test(character) ? 2 : 1;
    if (width <= 14) prefix += character;
    if (width > 16) return prefix + '...';
  }
  return name;
}

function playerNameLabels(peers) {
  const groups = new Map();
  // The welcome snapshot and subsequent joins both follow server admission order.
  for (const {id, name} of peers) {
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(id);
  }
  const labels = new Map();
  for (const [name, ids] of groups) {
    const visible = fitHeadName(name);
    ids.forEach((id, index) => labels.set(id, ids.length > 1 ? visible + '#' + (index + 1) : visible));
  }
  return labels;
}

function createCinemaRoom({scene, plan, notify, onReset, onOccupancy, onJoined, onMark, onMarksReset, onSelfNameLabel, onMicFeedback, onScreenShareState}) {
  const el = id => document.getElementById(id);
  const dialog = el('room-dialog'), form = el('room-login'), bar = el('room-bar');
  const message = el('room-message'), mode = el('voice-mode');
  const ptt = el('push-talk'), toggleMic = el('toggle-mic'), talkButton = el('talk');
  const talkLabel = talkButton.lastChild, voiceStatus = el('voice-status');
  const micIndicator = el('mic-indicator');
  const peers = new Map(), pending = new Map();
  const voiceOverlay = el('voice-overlay'), voiceRows = new Map();
  const hudRoom = el('hud-room'), hudMembers = el('hud-members'), hudList = el('hud-member-list');
  el('room-roster').append(bar);
  let lastMicOpen = null, voiceOverlayFrame = 0;
  const settings = window.cinemaSettings;
  const hideInput = el('room-hide-ip'), hideIpRow = el('room-hide-ip-row'), relayInput = el('voice-relay');
  try { hideInput.checked = localStorage.getItem('cinema-hide-ip') === '1'; } catch {}
  let requirePrivacy = false, manualRelay = false;
  function applyLoginOptions(info) {
    const hideOpt = Boolean(info?.hideIpOption);
    if (hideIpRow) hideIpRow.hidden = hideOpt;
    if (hideOpt && hideInput) hideInput.checked = false;
  }
  const teamInput = el('room-team'), customInput = el('room-custom-team'), colorInput = el('room-color');
  const customOption = '__custom__';
  teamInput.add(new Option('选择本场支持战队', ''));
  teamInput.add(new Option('中立观众', 'none'));
  for (const team of settings.teams) teamInput.add(new Option(team === 'Falcons' ? 'Falcons · 猎鹰' : team, team));
  teamInput.add(new Option('自定义战队…', customOption));
  function showCustomTeam() {
    customInput.required = teamInput.value === customOption;
    el('room-custom-team-row').hidden = !customInput.required;
  }
  function readProfile() {
    const {team, choseTeam, avatarColor} = settings.get();
    teamInput.value = !choseTeam ? '' : (team === 'none' || settings.teams.includes(team)) ? team : customOption;
    customInput.value = teamInput.value === customOption ? team : '';
    colorInput.value = avatarColor;
    showCustomTeam();
  }
  teamInput.onchange = showCustomTeam;
  readProfile();
  const audience = createRemoteAudience(scene, plan);
  let roomInfo, socket, selfId = '', intent = false, retry = 0, timer, counter = 0;
  let lastSend = 0, lastPose = null, listener = null, sourcePositions = new Map();
  let batchFields = null;
  let designTimer, nextDesignAt=0, pendingDesign;
  let connectionEpoch = 0, authEpoch = 0, lastPositionedAt = 0, lastRoster = '', listening = false;
  let micStatus = {mode: 'off'};
  let joinedCuePlayed = false, pttPressed = false, heldTalk = null;
  const skipMic = el('room-skip-mic');
  const micGuide = el('room-mic-guide'), micGuideSub = el('room-mic-guide-sub');
  const skipMicLock = el('room-skip-mic-lock'), skipMicCountdown = el('room-skip-mic-countdown');
  const SKIP_MIC_LOCK_MS = 5000;
  let micDecision = null, leavingPage = false, modeRevision = 0, skipMicTimer = null;
  const lastNameKey = 'cinema-last-name';
  const autoRoomKey = roomId => 'cinema-auto-room:' + location.origin + '|' + roomId;
  const promptLoginKey = roomId => 'cinema-prompt-login:' + location.origin + '|' + roomId;
  const REMEMBERED_MASK = '••••••••';
  const passwordInput = el('room-password');
  const cancelAutoLoginBtn = el('settings-cancel-auto-login');
  function readAutoRoom(roomId) {
    try {
      const raw = localStorage.getItem(autoRoomKey(roomId));
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }
  function saveAutoRoom(roomId, data) {
    try {
      localStorage.setItem(autoRoomKey(roomId), JSON.stringify(data));
      localStorage.removeItem(promptLoginKey(roomId));
    } catch {}
  }
  function clearAutoRoom(roomId) {
    if (!roomId) return;
    try { localStorage.removeItem(autoRoomKey(roomId)); } catch {}
  }
  function hasPromptLogin(roomId) {
    if (!roomId) return false;
    try { return localStorage.getItem(promptLoginKey(roomId)) === '1'; } catch { return false; }
  }
  function setPromptLogin(roomId, enabled) {
    if (!roomId) return;
    try {
      if (enabled) localStorage.setItem(promptLoginKey(roomId), '1');
      else localStorage.removeItem(promptLoginKey(roomId));
    } catch {}
  }
  function hasJoinedHere(roomId) {
    if (!roomId) return false;
    try { return Boolean(sessionStorage.getItem('cinema-joined-' + roomId)); } catch { return false; }
  }
  function applyRememberedPasswordMask(rememberedName) {
    if (!passwordInput) return;
    passwordInput.required = !rememberedName;
    if (rememberedName) {
      passwordInput.placeholder = '已记住，可直接进入或重新输入';
      if (!passwordInput.value && passwordInput.dataset.userEdited !== '1') {
        passwordInput.value = REMEMBERED_MASK;
        passwordInput.dataset.rememberedMask = '1';
      }
    } else {
      passwordInput.placeholder = '输入房主提供的密码';
      if (passwordInput.dataset.rememberedMask === '1') {
        passwordInput.value = '';
        delete passwordInput.dataset.rememberedMask;
      }
    }
  }
  passwordInput?.addEventListener('focus', () => {
    if (passwordInput.dataset.rememberedMask === '1') passwordInput.select();
  });
  passwordInput?.addEventListener('input', () => {
    delete passwordInput.dataset.rememberedMask;
    passwordInput.dataset.userEdited = '1';
  });
  function syncCancelAutoLoginButton() {
    if (!cancelAutoLoginBtn) return;
    if (!roomInfo || soloServer()) {
      cancelAutoLoginBtn.hidden = true;
      return;
    }
    const active = !hasPromptLogin(roomInfo.roomId) && (Boolean(readAutoRoom(roomInfo.roomId)) || hasJoinedHere(roomInfo.roomId));
    cancelAutoLoginBtn.hidden = false;
    cancelAutoLoginBtn.disabled = !active;
    cancelAutoLoginBtn.textContent = active ? '取消免密登录' : '已取消免密登录';
  }
  cancelAutoLoginBtn?.addEventListener('click', () => {
    if (!roomInfo || cancelAutoLoginBtn.disabled) return;
    clearAutoRoom(roomInfo.roomId);
    setPromptLogin(roomInfo.roomId, true);
    try { sessionStorage.removeItem('cinema-joined-' + roomInfo.roomId); } catch {}
    const rememberBox = el('room-remember');
    if (rememberBox) rememberBox.checked = false;
    syncCancelAutoLoginButton();
    const saveStatus = el('settings-save-status');
    if (saveStatus) {
      saveStatus.textContent = '已取消免密登录，下次打开将弹出登录框（仍预填账号密码）';
      saveStatus.setAttribute('data-visible', '');
    }
  });
  document.addEventListener('cinema-settings-open', syncCancelAutoLoginButton);
  function getViewerId() {
    try {
      const id = localStorage.getItem('cinema-viewer-id') || crypto.randomUUID();
      localStorage.setItem('cinema-viewer-id', id);
      return id;
    } catch { return undefined; }
  }
  async function attemptAutoLogin(info, autoRoom) {
    const rememberedName = info.rememberedName;
    if (!rememberedName || !autoRoom) return false;
    const epoch = ++authEpoch;
    const hideIP = Boolean(autoRoom.hideIP && voice.supportsIPPrivacy);
    const {team, avatarColor} = settings.get();
    const teamName = team && team !== '' ? team : 'none';
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        roomId: info.roomId,
        name: rememberedName,
        viewerId: getViewerId(),
        password: '',
        remember: true,
        hideIP,
        team: teamName,
        avatarColor
      })
    });
    if (epoch !== authEpoch || leavingPage) return false;
    if (!response.ok) {
      if (response.status === 401) clearAutoRoom(info.roomId);
      return false;
    }
    const payload = await response.json().catch(() => ({}));
    if (epoch !== authEpoch || leavingPage) return false;
    if (hideIP && payload.hideIP !== true) return false;
    const verified = await discover();
    if (epoch !== authEpoch || leavingPage || !verified.authenticated) return false;
    requirePrivacy = hideIP;
    try {
      sessionStorage.setItem('cinema-joined-' + info.roomId, hideIP ? 'private' : '1');
      localStorage.setItem(lastNameKey, rememberedName);
    } catch {}
    syncCancelAutoLoginButton();
    const savedMic = savedMicChoice(info.roomId);
    if (savedMic === 'open-muted') voice.setMode('open', {startMuted: true});
    else if (savedMic === 'open' || savedMic === 'ptt' || savedMic === 'off') voice.setMode(savedMic);
    else voice.setMode('off');
    if (!leavingPage && epoch === authEpoch) {
      intent = true;
      connect();
      notify('欢迎回来，' + rememberedName);
    }
    return true;
  }
  function saveMicChoice(roomId, choice, persist=true) {
    try { sessionStorage.setItem('cinema-admission-mic-'+roomId, choice); } catch {}
    if (persist) try { localStorage.setItem('cinema-mic-choice-'+roomId, choice); } catch {}
  }
  function savedMicChoice(roomId) {
    try {
      const value=localStorage.getItem('cinema-mic-choice-'+roomId);
      return ['off','ptt','open','open-muted'].includes(value) ? value : null;
    } catch { return null; }
  }
  function clearSkipMicLock() {
    clearInterval(skipMicTimer);
    skipMicTimer = null;
    skipMic.disabled = false;
    delete skipMic.dataset.locked;
    skipMic.removeAttribute('title');
    if (skipMicLock) skipMicLock.hidden = true;
  }
  function renderMicGuideSub(openMode, talkKey) {
    if (!micGuideSub) return;
    micGuideSub.textContent = '';
    if (openMode) {
      micGuideSub.textContent = '入房后将使用自由麦。';
      return;
    }
    const kbd = document.createElement('kbd');
    kbd.textContent = talkKey;
    micGuideSub.append('入房后按住 ', kbd, ' 才会发言。');
  }
  async function prepareAdmissionMic(roomId) {
    const saved=savedMicChoice(roomId);
    if (saved === 'off' || saved === 'open-muted') {
      await voice.setMode(saved === 'off' ? 'off' : 'open', {startMuted:saved === 'open-muted'});
      saveMicChoice(roomId,saved,false);
      return;
    }
    if (!dialog.open) show();
    form.hidden = true;
    el('room-close').disabled = true;
    el('room-forget').hidden = true;
    status('');
    const talkKey = el('talk').querySelector('kbd').textContent;
    renderMicGuideSub(saved === 'open', talkKey);
    if (micGuide) micGuide.hidden = false;
    clearSkipMicLock();
    skipMic.hidden = false;
    skipMic.disabled = true;
    skipMic.dataset.locked = 'true';
    skipMic.title = '若不同意麦克风权限，需等待 5 秒后才能只收听继续入房';
    if (skipMicLock) skipMicLock.hidden = false;
    if (skipMicCountdown) skipMicCountdown.textContent = '5s';
    const unlockAt = Date.now() + SKIP_MIC_LOCK_MS;
    skipMicTimer = setInterval(() => {
      const left = Math.ceil((unlockAt - Date.now()) / 1000);
      if (left > 0) {
        if (skipMicCountdown) skipMicCountdown.textContent = left + 's';
      } else {
        clearSkipMicLock();
        if (dialog.open && !skipMic.hidden) skipMic.focus();
      }
    }, 150);
    const choice = await new Promise(resolve => {
      const finish = granted => {
        if (micDecision !== finish) return;
        micDecision = null;
        clearSkipMicLock();
        if (!granted) voice.setMode('off');
        resolve(granted ? (saved === 'open' ? 'open' : 'ptt') : 'off');
      };
      micDecision = finish;
      (async () => {
        try {
          if (document.fullscreenElement === el('stage')) await document.exitFullscreen();
          if (micDecision === finish) finish(await voice.setMode(saved === 'open' ? 'open' : 'ptt', {requestMicrophone:true}));
        } catch { finish(false); }
      })();
    });
    clearSkipMicLock();
    if (micGuide) micGuide.hidden = true;
    skipMic.hidden = true;
    el('room-close').disabled = false;
    if (!leavingPage) saveMicChoice(roomId, choice, true);
  }
  skipMic.onclick = () => { if (!skipMic.disabled) micDecision?.(false); };
  dialog.addEventListener('cancel', event => { if (micDecision) event.preventDefault(); });
  function drawVoice() {
    const s = micStatus;
    const openMic = s.mode === 'open';
    const muted = openMic && s.muted;
    const toggleLabel = muted ? '开麦' : '闭麦';
    if (micIndicator) {
      const transmitting = Boolean(selfId && s.transmitting);
      micIndicator.hidden = !selfId;
      micIndicator.dataset.transmitting = String(transmitting);
      micIndicator.setAttribute('aria-label', transmitting ? '麦克风已开启' : '麦克风已关闭');
    }
    ptt.hidden = s.mode !== 'ptt';
    if (toggleMic) {
      toggleMic.hidden = !openMic;
      if (toggleMic.textContent !== toggleLabel) toggleMic.textContent = toggleLabel;
    }
    talkButton.hidden = Boolean(selfId) && s.mode === 'off';
    const label = selfId && openMic ? toggleLabel : '按住说话';
    if (talkLabel.textContent !== label) talkLabel.textContent = label;
    const status = s.error || (muted ? '麦克风已关闭' : s.pending ? '等候麦克风' :
      s.transmitting ? '麦克风已开' : !s.listening && selfId ? '点画面启用收听' : '');
    if (voiceStatus.textContent !== status) voiceStatus.textContent = status;
    mode.disabled = !selfId;
    const settingsMicStatus = el('settings-mic-status');
    if (settingsMicStatus) settingsMicStatus.textContent = !selfId ? '加入房间后可设置麦克风。' : s.error ||
      (s.pending ? '等待麦克风权限…' : s.mode === 'open' ? (s.muted ? '麦克风已关闭' : '麦克风已开启') :
        s.mode === 'ptt' ? '按住语音键时说话' : '麦克风已关闭，仅收听') +
      (s.active ? ({rnnoise:' · RNNoise 降噪',browser:' · 浏览器降噪',unavailable:' · 降噪不可用',off:' · 降噪关闭'}[s.noiseMode] || '') : '');
  }
  const soloServer = () => /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && location.port === '41731';
  function send(m) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(m));
    return true;
  }
  window.addEventListener('cinema-chat-send', event => {
    if (!selfId || !send({type:'chat',text:event.detail})) event.preventDefault();
  });
  const voice = createRoomVoice({
    plan, sendSignal: signal => send({type:'voice-signal', ...signal}),
    getPeerVolume:id=>(settings?.peerVolume(peers.get(id)?.voiceKey || id) ?? 100)/100,
    getSfxVolume: () => (settings?.get().sfxVolume ?? 10) / 100,
    sendFallback: data => send({type:'voice-fallback', ...data}),
    sendPcm(to, pcm) {
      if (!selfId || socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 24000) return false;
      const frame = new Uint8Array(36 + pcm.byteLength);
      for (let i = 0; i < 36; i++) frame[i] = to.charCodeAt(i);
      frame.set(new Uint8Array(pcm),36);
      socket.send(frame);
      return true;
    }, notify,
    onStatus(s) {
      const pttChanged = selfId && s.mode === 'ptt' && micStatus.mode === 'ptt' && s.transmitting !== micStatus.transmitting;
      micStatus = s;
      listening = s.listening;
      mode.value = s.mode;
      drawVoice();
      publishMicPresence();
      renderVoiceOverlay();
      if (pttChanged) onMicFeedback?.();
    }
  });
  settings.subscribe(({noiseSuppression}) => voice.setNoiseEnabled(noiseSuppression));
  hideInput.disabled = !voice.supportsIPPrivacy;
  function show() {
    voice.setPtt(false);
    if (!selfId && !dialog.open) {
      readProfile();
      if (roomInfo) {
        applyLoginOptions(roomInfo);
        const rememberBox = el('room-remember');
        if (rememberBox) rememberBox.checked = !hasPromptLogin(roomInfo.roomId);
        applyRememberedPasswordMask(roomInfo.rememberedName);
      }
    }
    if (!dialog.open) dialog.showModal();
    if (document.pointerLockElement) document.exitPointerLock();
    window.dispatchEvent(new Event('room-panel-open'));
    voice.resumeAudio();
    if (!selfId && !form.hidden) {
      const nameInput = el('room-name-input');
      const pwdInput = el('room-password');
      const target = nameInput?.value && pwdInput?.required ? pwdInput : nameInput;
      target?.focus({preventScroll: true});
    }
  }
  function status(text) { message.textContent = text; }
  function publishMicPresence(force = false) {
    if (!selfId) return;
    const open = Boolean(micStatus.transmitting);
    const me = peers.get(selfId);
    if (me) me.micOpen = open;
    if (force || open !== lastMicOpen) {
      if (send({type:'voice-presence', open})) lastMicOpen = open;
    }
  }
  function renderVoiceOverlay() {
    if (!voiceOverlay) return;
    if (voiceOverlayFrame) return;
    voiceOverlayFrame = requestAnimationFrame(() => {
      voiceOverlayFrame = 0;
      paintVoiceOverlay();
    });
  }
  function paintVoiceOverlay() {
    voiceOverlay.hidden = !selfId;
    for (const [id, row] of voiceRows) if (!peers.has(id)) { row.remove(); voiceRows.delete(id); }
    for (const peer of peers.values()) {
      let row = voiceRows.get(peer.id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'voice-overlay-row';
        row.setAttribute('role', 'listitem');
        const avatar = document.createElement('span');
        avatar.className = 'voice-overlay-avatar';
        const label = document.createElement('span');
        label.className = 'voice-overlay-label';
        const name = document.createElement('span');
        name.className = 'voice-overlay-name';
        const mute = document.querySelector('#mic-indicator .mic-muted').cloneNode(true);
        mute.classList.add('voice-overlay-mute');
        const slash = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        slash.setAttribute('d', 'M2 14 14 2');
        slash.setAttribute('stroke', '#e8645b');
        slash.setAttribute('stroke-width', '1.5');
        mute.append(slash);
        label.append(name, mute); row.append(avatar, label);
        voiceOverlay.append(row); voiceRows.set(peer.id, row);
      }
      const open = peer.id === selfId ? Boolean(micStatus.transmitting) : peer.micOpen;
      const speaking = open === true && (peer.state?.speech || 0) > .12;
      const state = open === false ? 'muted' : open === true ? (speaking ? 'speaking' : 'silent') : 'unknown';
      if (row.dataset.status !== state) row.dataset.status = state;
      const avatar = row.firstElementChild;
      const initial = Array.from(peer.name.trim())[0] || '?';
      if (avatar.textContent !== initial) avatar.textContent = initial;
      const name = row.querySelector('.voice-overlay-name');
      if (name.textContent !== peer.name) name.textContent = peer.name;
      row.querySelector('.voice-overlay-mute').style.display = state === 'muted' ? '' : 'none';
      row.setAttribute('aria-label', peer.name + (state === 'muted' ? '，已闭麦' : state === 'speaking' ? '，说话中' : state === 'silent' ? '，麦克风开启' : '，麦克风状态未知'));
    }
  }
  function renderRoster() {
    const snapshot = [...peers.values()].map(p => [p.id,p.name,p.seat, (p.state?.speech || 0) > 0.12,p.team]);
    const encoded = JSON.stringify(snapshot);
    if (encoded === lastRoster) return;
    lastRoster = encoded;
    el('room-members').replaceChildren(...snapshot.map(([id,name,seat,talking,team]) => {
      const li = document.createElement('li');
      li.dataset.id=id; li.dataset.seat=seat || ''; li.dataset.speaking=String(talking);
      li.textContent = name + (id === selfId ? '（我）' : '') + ' · ' + (seat || '走道') +
        (team && team!=='none' ? ' · 支持 '+team : '') + (talking ? ' · 说话中' : '');
      return li;
    }));
    el('room-people').textContent = '房内 ' + peers.size + ' 人';
    hudList.replaceChildren(...snapshot.map(([id,name]) => {
      const li = document.createElement('li');
      li.textContent = name + (id === selfId ? '（我）' : '');
      return li;
    }));
  }
  function drawState() {
    const online = Boolean(selfId);
    const privateVoice = peers.get(selfId)?.hideIP === true;
    relayInput.checked = privateVoice || manualRelay;
    relayInput.disabled = privateVoice;
    el('voice-relay-label').textContent = privateVoice ? 'IP 隐私已开启 · 语音仅走房间中继' : '语音固定走房间中继';
    form.hidden = online;
    el('room-roster').hidden = !online;
    bar.hidden = !online;
    el('mic-mouth').hidden = online;
    drawVoice();
    el('room-menu').textContent = online ? '房内 ' + peers.size + ' 人' : '联机房间';
    hudRoom.querySelector('span').textContent = online ? '房内 ' + peers.size + ' 人' : '联机房间';
    if (!online) { hudMembers.hidden = true; hudRoom.setAttribute('aria-expanded','false'); }
    el('room-title').textContent = online ? '房间成员' : '加入观战房';
    renderRoster();
    onOccupancy(new Map([...peers.values()].filter(p => p.id !== selfId && p.seat)
      .map(p=>[p.seat,p.team && p.team!=='none' ? p.name+' · '+p.team : p.name])));
  }
  function syncPeers() {
    for (const [id, label] of playerNameLabels(peers.values())) {
      if (id === selfId) onSelfNameLabel?.(label);
      else audience.setNameLabel(id, label);
    }
    const privateIds = new Set([...peers.values()].filter(p => p.hideIP === true).map(p => p.id));
    voice.setPeers([...peers.keys()], privateIds);
    settings?.setPeers([...peers.values()].filter(p=>p.id!==selfId).map(p=>({id:p.voiceKey || p.id,name:p.name})));
    drawState();
    renderVoiceOverlay();
  }
  function reset() {
    const wasJoined = Boolean(selfId);
    clearTimeout(designTimer);
    designTimer=null;
    pendingDesign=null;
    nextDesignAt=0;
    selfId = '';
    batchFields = null;
    lastMicOpen = null;
    pttPressed = false;
    heldTalk = null;
    voice.setPtt(false);
    voice.setPeers([]);
    voice.setIdentity('');
    stopScreenShareClient(false);
    stopScreenShareReceiver();
    ssState = { active: false };
    renderScreenShareUI();
    for (const id of peers.keys()) audience.remove(id);
    peers.clear();
    renderVoiceOverlay();
    settings?.setPeers([]);
    for (const item of pending.values()) item.resolve(false);
    pending.clear();
    onMarksReset?.();
    if (wasJoined) onReset();
    lastSend = 0;
    lastPose = null;
    listener = null;
    drawState();
  }
  function renderAnnouncement(announcement) {
    const barEl = el('room-announcement');
    const textEl = el('room-announcement-text');
    if (!barEl || !textEl) return;
    const text = announcement?.text || '';
    textEl.textContent = text;
    barEl.hidden = !text;
  }
  el('room-announcement-close')?.addEventListener('click', () => {
    const barEl = el('room-announcement');
    if (barEl) barEl.hidden = true;
  });

  // Screen sharing controller (WebRTC P2P direct default + optional HTTP relay)
  const ssStatusText = el('screen-share-status-text');
  const ssMeta = el('screen-share-meta');
  const ssPwGroup = el('screen-share-password-group');
  const ssPwInput = el('screen-share-password');
  const ssUnlockBtn = el('screen-share-unlock');
  const ssAuthBadge = el('screen-share-auth-badge');
  const ssAudioCheck = el('screen-share-audio');
  const ssStartBtn = el('screen-share-start');
  const ssStopBtn = el('screen-share-stop');
  const ssMsg = el('screen-share-message');
  const syncedVideo = el('synced-program');
  let ssConfig = { allowClientShare: false, passwordConfigured: false, maxBandwidthMbps: 15, maxBitrateMbps: 2.5, transport: 'p2p' };
  let ssState = { active: false };
  let ssUnlocked = false;
  let ssIceServers = [];
  let ssPublisher = null, ssPublisherSessionId = '';
  let ssReceiver = null, ssReceiverSessionId = '', ssLiveStats = null;
  let ssBusy = false;

  function setScreenShareMsg(text = '', isError = false) {
    if (!ssMsg) return;
    ssMsg.textContent = text;
    ssMsg.style.color = isError ? '#ff9d94' : '#9be39b';
  }
  function updateScreenShareConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    const prevConfigured = ssConfig.passwordConfigured;
    ssConfig = {
      allowClientShare: Boolean(cfg.allowClientShare),
      passwordConfigured: Boolean(cfg.passwordConfigured),
      maxBandwidthMbps: Number(cfg.maxBandwidthMbps) || 15,
      maxBitrateMbps: Number(cfg.maxBitrateMbps) || 2.5,
      transport: cfg.transport === 'relay' ? 'relay' : 'p2p',
    };
    if (!ssConfig.allowClientShare || !ssConfig.passwordConfigured) ssUnlocked = false;
    else if (!prevConfigured && ssConfig.passwordConfigured) ssUnlocked = false;
    renderScreenShareUI();
  }
  function stopScreenShareReceiver() {
    if (ssReceiver) {
      ssReceiver.stop();
      ssReceiver = null;
    }
    ssReceiverSessionId = '';
  }
  function stopScreenShareClient(notifyServer = true) {
    const activeSid = ssPublisherSessionId;
    const activePeerId = selfId;
    if (ssPublisher) {
      ssPublisher.stop();
      ssPublisher = null;
    }
    ssPublisherSessionId = '';
    if (syncedVideo) delete syncedVideo.dataset.localPreview;
    if (notifyServer && activeSid) {
      if (activePeerId) send({ type: 'screen-share-stop', sessionId: activeSid });
      fetch('/api/screen-share/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSid, ...(activePeerId ? { peerId: activePeerId } : {}) }),
      }).catch(() => {});
    }
  }
  function applyScreenShareState(nextState) {
    if (!nextState || typeof nextState !== 'object') return;
    updateScreenShareConfig(nextState);
    ssState = nextState;
    if (nextState.active) {
      if (ssPublisher && nextState.sharerId === selfId && nextState.sessionId === ssPublisherSessionId) {
        onScreenShareState?.(true, nextState);
        renderScreenShareUI();
        return;
      }
      stopScreenShareClient(false);
      if (ssReceiverSessionId !== nextState.sessionId && syncedVideo && window.createScreenShareReceiver) {
        stopScreenShareReceiver();
        ssReceiverSessionId = nextState.sessionId;
        delete syncedVideo.dataset.localPreview;
        ssReceiver = window.createScreenShareReceiver({
          video: syncedVideo,
          sessionId: nextState.sessionId,
          sharerId: nextState.sharerId,
          transport: nextState.transport || ssConfig.transport,
          iceServers: ssIceServers,
          maxBitrateMbps: nextState.maxBitrateMbps || ssConfig.maxBitrateMbps,
          sendSignal: payload => {
            if (selfId) send({ type: 'screen-signal', ...payload });
          },
          onStats: st => {
            ssLiveStats = st;
            window.dispatchEvent(new CustomEvent('cinema-screen-stats', { detail: st }));
            renderScreenShareUI();
          },
        });
      }
      onScreenShareState?.(true, nextState);
    } else {
      ssLiveStats = null;
      stopScreenShareReceiver();
      if (ssPublisher) stopScreenShareClient(false);
      onScreenShareState?.(false, null);
    }
    renderScreenShareUI();
  }
  function renderScreenShareUI() {
    if (!ssStatusText) return;
    const isSharingSelf = Boolean(ssPublisher && ssState?.active && ssState.sharerId === selfId);
    const transportText = ssConfig.transport === 'relay' ? '服务器 HTTP 中继' : 'WebRTC P2P 直连（不走 Cloudflare 媒体代理）';
    if (ssState?.active) {
      ssStatusText.textContent = isSharingSelf ? '你正在共享屏幕' : `${ssState.sharerName || '房主'} 正在共享屏幕`;
      ssStatusText.style.color = '#7ee787';
    } else if (!selfId) {
      ssStatusText.textContent = '加入联机房间后可使用屏幕共享';
      ssStatusText.style.color = '#c9b5a4';
    } else if (!ssConfig.allowClientShare) {
      ssStatusText.textContent = '当前仅房主可开启共享（可正常观看）';
      ssStatusText.style.color = '#f2cc60';
    } else {
      ssStatusText.textContent = '房间空闲 · 已开放客户端共享';
      ssStatusText.style.color = '#79c0ff';
    }
    if (ssMeta) {
      const liveText = ssState?.active && ssLiveStats?.width && ssLiveStats?.height
        ? ` ｜ 实时：${ssLiveStats.width}×${ssLiveStats.height} ${ssLiveStats.fps || 0}fps ${ssLiveStats.kbps ? (ssLiveStats.kbps / 1000).toFixed(1) + ' Mbps ' : ''}${ssLiveStats.codec || ''}`
        : '';
      ssMeta.textContent = `传输方式：${transportText} ｜ 服务端允许上限：总带宽 ${ssConfig.maxBandwidthMbps.toFixed(1)} Mbps · 单路 ${ssConfig.maxBitrateMbps.toFixed(1)} Mbps${liveText}`;
    }
    if (ssPwGroup) {
      ssPwGroup.hidden = !ssConfig.allowClientShare;
    }
    if (ssAuthBadge) {
      if (!ssConfig.allowClientShare) ssAuthBadge.textContent = '房主尚未开启客户端共享';
      else if (!ssConfig.passwordConfigured) ssAuthBadge.textContent = '房主尚未配置共享权限密码';
      else if (ssUnlocked) ssAuthBadge.textContent = '权限密码已验证通过（点击下方即可弹窗选屏幕）';
      else ssAuthBadge.textContent = '请输入房主提供的共享权限密码';
    }
    if (ssStartBtn) {
      ssStartBtn.hidden = isSharingSelf;
      const busyByOther = Boolean(ssState?.active && !isSharingSelf);
      ssStartBtn.disabled = ssBusy || !selfId || !ssConfig.allowClientShare || !ssConfig.passwordConfigured || busyByOther;
    }
    if (ssStopBtn) {
      ssStopBtn.hidden = !isSharingSelf;
      ssStopBtn.disabled = ssBusy;
    }
    if (ssUnlockBtn) {
      ssUnlockBtn.disabled = ssBusy || !selfId || !ssConfig.allowClientShare || !ssConfig.passwordConfigured;
    }
  }
  async function syncScreenShareStatus() {
    if (!selfId) return;
    try {
      const res = await fetch('/api/screen-share/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      ssUnlocked = Boolean(data.unlocked);
      applyScreenShareState(data);
    } catch {}
  }
  async function unlockScreenShare(password) {
    const res = await fetch('/api/screen-share/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      ssUnlocked = false;
      renderScreenShareUI();
      throw new Error(body.message || '共享权限密码验证失败');
    }
    ssUnlocked = true;
    renderScreenShareUI();
    return body;
  }
  ssUnlockBtn?.addEventListener('click', async () => {
    const pw = ssPwInput?.value || '';
    if (!pw) { setScreenShareMsg('请先输入共享权限密码', true); ssPwInput?.focus(); return; }
    ssBusy = true;
    renderScreenShareUI();
    try {
      await unlockScreenShare(pw);
      if (ssPwInput) ssPwInput.value = '';
      setScreenShareMsg('验证成功！现在可以点击「开始共享屏幕」。');
    } catch (err) {
      setScreenShareMsg(err.message, true);
    } finally {
      ssBusy = false;
      renderScreenShareUI();
    }
  });
  ssStartBtn?.addEventListener('click', async () => {
    if (ssBusy || !selfId) return;
    if (!window.captureDisplayMedia || !window.createScreenSharePublisher) {
      setScreenShareMsg('屏幕共享模块未就绪，请刷新页面后重试', true);
      return;
    }
    const startEpoch = connectionEpoch;
    const startSelfId = selfId;
    const isStale = () => leavingPage || connectionEpoch !== startEpoch || selfId !== startSelfId;
    ssBusy = true;
    renderScreenShareUI();
    let stream = null;
    try {
      if (!ssUnlocked) {
        const pw = ssPwInput?.value || '';
        if (!pw) {
          throw new Error('请先输入并验证共享权限密码');
        }
        await unlockScreenShare(pw);
        if (ssPwInput) ssPwInput.value = '';
        if (isStale()) return;
      }
      const curSettings = settings?.get() || {};
      const preset = curSettings.screenPreset || '1080p30';
      const qualityMode = curSettings.screenQualityMode || 'detail';
      setScreenShareMsg('请在浏览器弹窗中选择要共享的屏幕、窗口或标签页…');
      stream = await window.captureDisplayMedia({ includeAudio: ssAudioCheck?.checked !== false, preset });
      if (isStale()) return;
      const reqBw = Math.min(ssConfig.maxBandwidthMbps, curSettings.screenBandwidthMbps || 15);
      const reqBr = Math.min(ssConfig.maxBitrateMbps, curSettings.screenBitrateMbps || 2.5);
      const startRes = await fetch('/api/screen-share/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          peerId: startSelfId,
          maxBandwidthMbps: Math.max(7.5, reqBw),
          maxBitrateMbps: Math.max(1.5, reqBr),
        }),
      });
      const data = await startRes.json().catch(() => ({}));
      if (isStale()) {
        if (startRes.ok && data?.state?.sessionId) {
          fetch('/api/screen-share/stop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: data.state.sessionId, peerId: startSelfId }),
            keepalive: true,
          }).catch(() => {});
        }
        return;
      }
      if (!startRes.ok) {
        if (startRes.status === 403) ssUnlocked = false;
        throw new Error(data.message || '无法发起屏幕共享');
      }
      stopScreenShareReceiver();
      ssPublisherSessionId = data.state.sessionId;
      ssIceServers = data.iceServers || ssIceServers;
      const captured = stream;
      stream = null;
      ssPublisher = window.createScreenSharePublisher({
        stream: captured,
        sessionId: ssPublisherSessionId,
        peerId: selfId,
        transport: data.state.transport,
        iceServers: ssIceServers,
        maxBandwidthMbps: data.state.maxBandwidthMbps,
        maxBitrateMbps: data.state.maxBitrateMbps,
        preset,
        qualityMode,
        sendSignal: payload => { if (selfId) send({ type: 'screen-signal', ...payload }); },
        onStats: st => {
          ssLiveStats = st;
          window.dispatchEvent(new CustomEvent('cinema-screen-stats', { detail: st }));
          renderScreenShareUI();
        },
        onEnded: reason => {
          ssLiveStats = null;
          stopScreenShareClient(true);
          onScreenShareState?.(false, null);
          ssState = { ...ssState, active: false };
          const failures = {
            relay_backlog: '上行网络跟不上录制速度，已停止共享。请降低码率后重试。',
            relay_upload_error: '中继上传中断，已停止共享。请检查网络后重试。',
            relay_recording_error: '浏览器无法继续录制，已停止共享。',
            relay_start_error: '无法启动 WebM 中继，请检查共享设置或改用 WebRTC 直连。',
          };
          setScreenShareMsg(failures[reason] || (reason === 'browser_track_ended' ? '屏幕共享已停止' : '屏幕共享连接已结束'), Boolean(failures[reason]));
          renderScreenShareUI();
        },
      });
      for (const vid of data.viewerIds || []) {
        void ssPublisher.addViewer(vid);
      }
      if (syncedVideo) {
        syncedVideo.dataset.localPreview = '1';
        syncedVideo.muted = true;
        syncedVideo.srcObject = captured;
        syncedVideo.play().catch(() => {});
      }
      ssState = data.state;
      onScreenShareState?.(true, data.state);
      setScreenShareMsg('正在共享屏幕！');
      const settingsDialog = el('settings-dialog');
      if (settingsDialog?.open) settingsDialog.close();
    } catch (err) {
      if (stream) {
        for (const t of stream.getTracks()) try { t.stop(); } catch {}
      }
      const msg = window.formatCaptureError ? window.formatCaptureError(err) : (err.message || '无法开启共享');
      if (/NotAllowedError/i.test(err?.name || '') && ssUnlocked) {
        setScreenShareMsg('权限密码已验证，请再次点击「开始共享屏幕」以打开系统选择窗。', true);
      } else {
        setScreenShareMsg(msg, true);
      }
    } finally {
      ssBusy = false;
      renderScreenShareUI();
    }
  });
  ssStopBtn?.addEventListener('click', () => {
    stopScreenShareClient(true);
    onScreenShareState?.(false, null);
    ssState = { ...ssState, active: false };
    setScreenShareMsg('已停止共享屏幕');
    renderScreenShareUI();
  });
  document.addEventListener('cinema-settings-open', () => {
    void syncScreenShareStatus();
    renderScreenShareUI();
  });
  function applyRoomChannel(channel, customStream = null) {
    if (!['zh','zh-official','en','huya','bili1883358196','custom'].includes(channel)) return;
    const nextSig = channel === 'custom' && customStream ? JSON.stringify(customStream) : '';
    const prevSig = window.cinemaRoomChannel === 'custom' && window.cinemaCustomStream ? JSON.stringify(window.cinemaCustomStream) : '';
    if (channel === window.cinemaRoomChannel && nextSig === prevSig) return;
    window.cinemaRoomChannel = channel;
    window.cinemaCustomStream = channel === 'custom' ? customStream : null;
    window.dispatchEvent(new CustomEvent('cinema-room-channel',{detail:{channel, customStream:window.cinemaCustomStream}}));
  }
  function receivePose(id, state, now) {
    const p = peers.get(id);
    if (!p || id === selfId) return;
    p.state = state;
    p.speechAt = now;
    if (document.hidden && listener) {
      const s = state;
      sourcePositions.set(id,{x:s.x,z:s.z,y:plan.floorHeight(s.x,s.z)+(s.jumpHeight || 0)+
        plan.spectatorScale*(1.24-0.94*s.crouch)+0.04*s.seated});
    }
  }
  function receive(m) {
    if (m.type === 'welcome') {
      const protectedSession = m.peers.find(p => p.id === m.selfId)?.hideIP === true;
      if ((requirePrivacy && !protectedSession) || (protectedSession && !voice.supportsIPPrivacy)) {
        // A shared browser cookie may have changed in another tab. Never negotiate
        // a direct connection if this tab joined with IP privacy enabled.
        intent = false;
        voice.setMode('off');
        socket.close();
        hideInput.checked = true;
        status('无法确认 IP 隐私保护。请刷新页面，保持勾选后重新入房。');
        show();
        return;
      }
      selfId = m.selfId;
      const fields = m.stateBatch?.fields;
      if (m.stateBatch?.version === 1 && Array.isArray(fields) && fields.length <= 32 &&
          fields.includes('x') && fields.includes('z') && fields.includes('yaw') &&
          fields.every(key => typeof key === 'string' && /^[a-zA-Z]+$/.test(key))) {
        batchFields = fields;
        send({type:'state-batch',version:1});
      }
      ssIceServers = m.iceServers || [];
      window.dispatchEvent(new CustomEvent('cinema-chat-history',{detail:m.chat || []}));
      applyRoomChannel(m.channel, m.customStream || null);
      renderAnnouncement(m.announcement || null);
      applyScreenShareState(m.screenShare || { active: false });
      retry = 0;
      for (const p of m.peers) {
        peers.set(p.id, p);
        if (p.id !== selfId) audience.add(p);
      }
      voice.setIdentity(selfId, m.iceServers, m.pcmFanoutId);
      syncPeers();
      publishMicPresence(true);
      renderVoiceOverlay();
      if (settings) {
        send({type:'support',team:settings.get().team});
        send({type:'avatar-color',color:settings.get().avatarColor});
      }
      const ticket=Object.freeze(m.ticket);
      const self=peers.get(selfId);
      window.ticketInventory.useProfile(m.roomId || ticket.roomId, self.voiceKey || ticket.username, self.gear);
      onJoined(ticket, self);
      for (const mark of m.marks ?? []) onMark?.(mark, false);
      document.dispatchEvent(new CustomEvent('cinema-admission',{detail:ticket}));
      status('');
      dialog.close();
      el('game').focus({preventScroll:true});
      if (!joinedCuePlayed) {
        joinedCuePlayed = true;
        voice.playCue?.('join');
      }
      return;
    }
    if (!selfId) return;
    if (m.type === 'chat-rejected') { window.dispatchEvent(new CustomEvent('cinema-chat-rejected',{detail:m.reason})); return; }
    if (m.type === 'chat') {
      window.dispatchEvent(new CustomEvent('cinema-chat-message',{detail:m.item}));
      return;
    }
    if (m.type === 'prop-design') {
      const peer=peers.get(m.id);
      if(peer){peer.propDesign=m.design;audience.setPropDesign(m.id,m.design);}
      return;
    }
    if (m.type === 'kicked') {
      intent = false;
      joinedCuePlayed = false;
      pttPressed = false;
      connectionEpoch++;
      clearAutoRoom(roomInfo?.roomId);
      try { if (roomInfo?.roomId) sessionStorage.removeItem('cinema-joined-' + roomInfo.roomId); } catch {}
      clearTimeout(timer);
      socket?.close();
      socket = null;
      voice.setMode('off');
      reset();
      status(m.reason || '已被房主移出房间');
      show();
      return;
    }
    if (m.type === 'admin-mute') {
      if (m.muted) {
        if (pttPressed || (micStatus.mode === 'open' && !micStatus.muted)) {
          pttPressed = false;
          voice.playCue?.('mic-off');
        }
        voice.setMode('off');
        notify('房主已将你的麦克风静音');
      } else {
        notify('房主已解除你的禁麦');
      }
      return;
    }
    if (m.type === 'announcement') { renderAnnouncement(m.announcement || null); return; }
    if (m.type === 'channel') { applyRoomChannel(m.channel, m.customStream || null); return; }
    if (m.type === 'screen-share-config') { updateScreenShareConfig(m.config); return; }
    if (m.type === 'screen-share-state') { applyScreenShareState(m); return; }
    if (m.type === 'screen-share-stopped') {
      if (ssPublisher && (!m.sessionId || m.sessionId === ssPublisherSessionId)) {
        stopScreenShareClient(false);
        onScreenShareState?.(false, null);
        ssState = { ...ssState, active: false };
        const reasons = {
          stopped_by_host: '房主已强制停止本次屏幕共享',
          taken_over_by_host: '房主已接管大银幕共享',
          disabled_by_host: '房主关闭了客户端屏幕共享权限',
        };
        const msg = reasons[m.reason] || '屏幕共享已结束';
        setScreenShareMsg(msg, Boolean(reasons[m.reason]));
        notify(msg);
        renderScreenShareUI();
      }
      return;
    }
    if (m.type === 'screen-share-viewer-join') {
      if (ssPublisher && m.sessionId === ssPublisherSessionId) void ssPublisher.addViewer(m.viewerId);
      return;
    }
    if (m.type === 'screen-share-viewer-leave') {
      if (ssPublisher && m.sessionId === ssPublisherSessionId) ssPublisher.removeViewer(m.viewerId);
      return;
    }
    if (m.type === 'screen-signal') {
      if (ssPublisher && m.sessionId === ssPublisherSessionId) void ssPublisher.handleSignal(m);
      else if (ssReceiver && m.sessionId === ssReceiverSessionId) void ssReceiver.handleSignal(m);
      return;
    }
    if (m.type === 'mark') {
      onMark?.(m.mark, true);
      voice.playMark(m.mark.origin, listener, m.mark.playerId);
      return;
    }
    if (m.type === 'peer-join') {
      peers.set(m.peer.id, m.peer);
      audience.add(m.peer);
      syncPeers();
      notify(m.peer.name + ' 进入了影厅');
      voice.playCue?.('join');
    } else if (m.type === 'peer-leave') {
      audience.remove(m.id);
      peers.delete(m.id);
      syncPeers();
    } else if (m.type === 'voice-presence') {
      const peer = peers.get(m.id);
      if (peer && typeof m.open === 'boolean') { peer.micOpen = m.open; renderVoiceOverlay(); }
    } else if (m.type === 'support') {
      const peer=peers.get(m.id);
      if(peer){peer.team=m.team;audience.setTeam(m.id,m.team);drawState();}
    } else if (m.type === 'avatar-color') {
      const peer = peers.get(m.id);
      if (peer) {
        peer.avatarColor = m.color;
        audience.setColor(m.id, m.color);
      }
    } else if (m.type === 'gear') {
      const peer = peers.get(m.id);
      if (peer) {
        peer.gear = m.gear;
        audience.setGear(m.id, m.gear);
      }
    } else if (m.type === 'state' || m.type === 'states') {
      const now = performance.now();
      if (m.type === 'state') receivePose(m.id, m.state, now);
      else {
        if (!batchFields || !Array.isArray(m.rows)) return;
        for (const row of m.rows) {
          if (!Array.isArray(row) || row.length !== batchFields.length + 1) continue;
          const state = {};
          for (let i = 0; i < batchFields.length; i++) state[batchFields[i]] = row[i + 1];
          receivePose(row[0], state, now);
        }
      }
      renderVoiceOverlay();
      if (document.hidden && listener) voice.updateSpatial(listener, sourcePositions);
      if (dialog.open) renderRoster();
    } else if (m.type === 'seat' || m.type === 'seat-denied') {
      if (m.type === 'seat' && peers.has(m.id)) peers.get(m.id).seat = m.seat;
      if (m.id === selfId || m.type === 'seat-denied') {
        const request = pending.get(m.requestId);
        if (request) {
          pending.delete(m.requestId);
          request.resolve(m.type === 'seat');
        }
        if (m.type === 'seat-denied') notify('这个座位已有人，请选旁边的空位。');
      }
      drawState();
    } else if (m.type === 'voice-signal' || m.type === 'voice-fallback') voice.handleSignal(m);
  }
  async function discover() {
    const r = await fetch('/api/room', {cache:'no-store'});
    if (!r.ok) throw Error('房间服务尚未启动');
    const info = await r.json();
    if (!info.roomId) throw Error('无法读取房间号');
    roomInfo = info;
    applyLoginOptions(info);
    if (info.screenShare) updateScreenShareConfig(info.screenShare);
    if (!selfId) applyRoomChannel(info.channel, info.customStream || null);
    if (!dialog.open) {
      applyRememberedPasswordMask(info.rememberedName);
      const rememberBox = el('room-remember');
      if (rememberBox) rememberBox.checked = !hasPromptLogin(info.roomId);
    } else if (passwordInput) {
      passwordInput.required = !info.rememberedName;
      if (!info.rememberedName && passwordInput.dataset.rememberedMask === '1') {
        passwordInput.value = '';
        delete passwordInput.dataset.rememberedMask;
        passwordInput.placeholder = '输入房主提供的密码';
      }
    }
    el('room-forget').hidden = !info.rememberedName;
    const nameInput = el('room-name-input');
    if (!nameInput.value) {
      if (info.rememberedName) nameInput.value = info.rememberedName;
      else {
        try {
          nameInput.value = localStorage.getItem(lastNameKey) || sessionStorage.getItem('cinema-name') || '';
        } catch {}
      }
    }
    el('room-code').textContent = 'NFT1 · 房间 ' + info.roomId;
    syncCancelAutoLoginButton();
    return info;
  }
  function connect() {
    const token = ++connectionEpoch;
    const prevSocket = socket;
    socket = null;
    prevSocket?.close();
    const url = new URL('/ws', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    socket = ws;
    ws.onmessage = e => {
      if (token !== connectionEpoch) return;
      if (typeof e.data === 'string') {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        receive(msg);
      } else if (selfId) voice.handlePcm(e.data);
    };
    ws.onclose = async () => {
      if (token !== connectionEpoch) return;
      reset();
      if (!intent) return;
      status('连接中断，正在重新加入…');
      if (!dialog.open) notify('房间连接中断，正在重连。');
      try {
        const info = await discover();
        if (token !== connectionEpoch) return;
        if (!info.authenticated) {
          intent = false;
          joinedCuePlayed = false;
          pttPressed = false;
          voice.setMode('off');
          status('请重新输入房间密码。');
          show();
          return;
        }
        if (info.count >= info.capacity) {
          intent = false; joinedCuePlayed = false; pttPressed = false; voice.setMode('off'); status('房间已满，请稍后再试。'); show(); return;
        }
      } catch { /* The host can be restarting. */ }
      if (intent && token === connectionEpoch) timer = setTimeout(connect, Math.min(10000, 450 * 2 ** Math.min(5,retry++)));
    };
  }
  async function openMenu() {
    if (soloServer()) {
      const preview = el('room-menu').dataset.previewRoom;
      if (preview) { location.assign(preview); return; }
    }
    if (selfId) renderRoster();
    show();
    try { await discover(); } catch { status('暂时连不上房主的服务。'); }
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (el('join-room').disabled) return;
    el('join-room').disabled = true;
    const epoch = ++authEpoch;
    voice.resumeAudio();
    try {
      const info = await discover();
      if (epoch !== authEpoch || leavingPage) return;
      const name = el('room-name-input').value.trim();
      const viewerId = getViewerId();
      const autoLogin = el('room-remember').checked;
      const rememberPayload = autoLogin || Boolean(info.rememberedName);
      const hideIP = roomInfo?.hideIpOption ? false : hideInput.checked;
      if (hideIP && !voice.supportsIPPrivacy) throw Error('请刷新页面以加载 IP 隐私保护。');
      const password = passwordInput.dataset.rememberedMask === '1' ? '' : passwordInput.value;
      const teamName=(teamInput.value === customOption ? customInput.value : teamInput.value).normalize('NFKC').trim();
      const avatarColor=colorInput.value;
      if (!teamName || [...teamName].length>24 || /[\p{Cc}\p{Cf}]/u.test(teamName)) throw Error('请选择支持战队，或选择中立观众。');
      if (!password && !info.rememberedName) throw Error('请重新输入本房密码。');
      if (hideIP) {
        // Prevent a half-completed private login from resuming an old public session.
        try { sessionStorage.removeItem('cinema-joined-'+info.roomId); } catch {}
        try { localStorage.setItem('cinema-hide-ip','1'); } catch {}
      }
      const response = await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({roomId:info.roomId, name, viewerId, password, remember:rememberPayload, hideIP, team:teamName, avatarColor})});
      if (!response.ok) {
        const messages={400:'请填入有效昵称。',401:'房间密码不正确。',409:'房间已满。',429:'尝试过于频繁，请稍后再试。'};
        throw Error(messages[response.status] || '登录失败，请稍后再试。');
      }
      if (hideIP && (await response.json()).hideIP !== true) throw Error('服务器尚未确认 IP 隐私保护，请稍后重新入房。');
      requirePrivacy = hideIP;
      settings.setAdmission(teamName, avatarColor);
      try { localStorage.setItem(lastNameKey, name); } catch {}
      if (autoLogin) saveAutoRoom(info.roomId, { name, hideIP });
      else {
        clearAutoRoom(info.roomId);
        setPromptLogin(info.roomId, true);
      }
      passwordInput.value='';
      delete passwordInput.dataset.rememberedMask;
      delete passwordInput.dataset.userEdited;
      const verified=await discover();
      if (!verified.authenticated) throw Error('浏览器未保留登录 Cookie，请允许此网站使用 Cookie 后再加入。');
      if (rememberPayload && verified.rememberedName!==name.normalize('NFKC')) notify('本次登录成功，但此设备未保存本次房间登录。');
      if (!rememberPayload && verified.rememberedName) notify('本次登录成功，但浏览器仍保留本房登录，可在房间菜单中再次清除。');
      if (leavingPage) return;
      try {
        sessionStorage.removeItem('cinema-name');
        sessionStorage.removeItem('cinema-admission-mic-'+info.roomId);
        if (autoLogin) sessionStorage.setItem('cinema-joined-'+info.roomId,hideIP ? 'private' : '1');
        else sessionStorage.removeItem('cinema-joined-'+info.roomId);
      } catch {}
      syncCancelAutoLoginButton();
      if (!hideIP) {
        try { localStorage.removeItem('cinema-hide-ip'); } catch {}
      }
      await prepareAdmissionMic(info.roomId);
      if (leavingPage || epoch !== authEpoch) return;
      status('正在进入…');
      intent = true;
      clearTimeout(timer);
      connect();
    } catch (error) {status(error.message);} finally {el('join-room').disabled=false;}
  });
  el('room-menu').onclick = el('room-people').onclick = openMenu;
  hudRoom.addEventListener('click', () => {
    if (!selfId) { openMenu(); return; }
    hudMembers.hidden = !hudMembers.hidden;
    hudRoom.setAttribute('aria-expanded', String(!hudMembers.hidden));
  });
  el('hud-room-manage').addEventListener('click', () => {
    hudMembers.hidden = true;
    hudRoom.setAttribute('aria-expanded','false');
    openMenu();
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#cinema-hud')) {
      hudMembers.hidden = true;
      hudRoom.setAttribute('aria-expanded','false');
    }
  });
  el('room-close').onclick = () => dialog.close();
  el('leave-room').onclick = async () => {
    const leaveBtn = el('leave-room');
    if (leaveBtn.disabled) return;
    leaveBtn.disabled = true;
    intent=false; joinedCuePlayed = false; pttPressed = false; authEpoch++; connectionEpoch++;
    clearAutoRoom(roomInfo?.roomId);
    try {sessionStorage.removeItem('cinema-joined-'+roomInfo?.roomId);} catch {}
    syncCancelAutoLoginButton();
    clearTimeout(timer); socket?.close(); socket=null;
    voice.setMode('off'); reset();
    try {
      const res = await fetch('/api/logout',{method:'POST'});
      if (!res.ok) throw Error();
      status('已离开房间。'); dialog.close();
    } catch { status('已断开联机。服务器暂时无法确认退出登录。'); }
    finally { leaveBtn.disabled = false; }
  };
  el('room-forget').onclick = async () => {
    const button=el('room-forget');
    button.disabled=true;
    try {
      const response=await fetch('/api/forget-login',{method:'POST'});
      if (!response.ok || (await discover()).rememberedName) throw Error();
      clearAutoRoom(roomInfo?.roomId);
      setPromptLogin(roomInfo?.roomId, false);
      try {sessionStorage.removeItem('cinema-name'); sessionStorage.removeItem('cinema-joined-'+roomInfo?.roomId);} catch {}
      passwordInput.value='';
      delete passwordInput.dataset.rememberedMask;
      delete passwordInput.dataset.userEdited;
      passwordInput.required=true;
      passwordInput.placeholder='输入房主提供的密码';
      syncCancelAutoLoginButton();
      status('已忘记本房登录，下次加入需要重新输入密码。');
    } catch {status('未能确认清除本房登录，请重试。');}
    finally {button.disabled=false;}
  };
  el('copy-room').onclick = async () => {
    const link = roomInfo.publicUrl || new URL('/r/'+roomInfo.roomId+'/',location.origin).href;
    try {await navigator.clipboard.writeText(link); status('房间网址已复制，密码请另行告知朋友。');}
    catch {status(link);}
  };
  mode.onchange=async () => {
    const selected = mode.value;
    const revision = ++modeRevision;
    const wasOpenActive = micStatus.mode === 'open' && !micStatus.muted;
    releaseTalk();
    const ready = await voice.setMode(selected, {requestMicrophone:selected === 'ptt'});
    if (revision === modeRevision && selfId) {
      if (ready && selected === 'open' && !wasOpenActive) voice.playCue?.('mic-on');
      else if (wasOpenActive && selected !== 'open') voice.playCue?.('mic-off');
      if (roomInfo) saveMicChoice(roomInfo.roomId, ready ? selected : 'off');
    }
  };
  relayInput.onchange = () => { manualRelay=relayInput.checked; voice.setForceRelay(manualRelay); };
  let lastTeam, lastColor, lastSpatial, lastDeafened, lastMicDeviceId, lastSpeakerDeviceId, lastScreenBw, lastScreenBr;
  window.cinemaVoiceLevel = () => voice.localLevel();
  settings?.subscribe(s=>{
    if (ssPublisher && (s.screenBandwidthMbps !== lastScreenBw || s.screenBitrateMbps !== lastScreenBr)) {
      ssPublisher.updateLimits({
        maxBandwidthMbps: Math.min(ssConfig.maxBandwidthMbps, s.screenBandwidthMbps || 15),
        maxBitrateMbps: Math.min(ssConfig.maxBitrateMbps, s.screenBitrateMbps || 2.5),
      });
    }
    lastScreenBw = s.screenBandwidthMbps;
    lastScreenBr = s.screenBitrateMbps;
    voice.updatePeerVolumes();
    if (s.spatialAudio !== lastSpatial) {
      lastSpatial = s.spatialAudio;
      voice.setSpatialEnabled?.(s.spatialAudio);
    }
    if (s.deafened !== lastDeafened) {
      lastDeafened = s.deafened;
      voice.setDeafened?.(s.deafened);
    }
    if (s.micDeviceId !== lastMicDeviceId) {
      lastMicDeviceId = s.micDeviceId;
      voice.setInputDevice?.(s.micDeviceId);
    }
    if (s.speakerDeviceId !== lastSpeakerDeviceId) {
      lastSpeakerDeviceId = s.speakerDeviceId;
      voice.setOutputDevice?.(s.speakerDeviceId);
    }
    if(selfId && s.team!==lastTeam)send({type:'support',team:s.team});
    if(selfId && s.avatarColor!==lastColor)send({type:'avatar-color',color:s.avatarColor});
    lastTeam=s.team;
    lastColor=s.avatarColor;
  });
  async function toggleOpenMic() {
    if (!selfId || micStatus.mode !== 'open') return;
    if (!voice.setMuted) { notify('请刷新页面以使用语音键切换开闭麦'); return; }
    const muted = !micStatus.muted;
    const changed = await voice.setMuted(muted);
    if (!selfId) return;
    if (!changed) {
      if (micStatus.mode === 'off' && micStatus.error) onMicFeedback?.();
      return;
    }
    if (micStatus.mode !== 'open' || micStatus.muted !== muted) return;
    if (roomInfo) saveMicChoice(roomInfo.roomId, muted ? 'open-muted' : 'open');
    voice.playCue?.(muted ? 'mic-off' : 'mic-on');
    onMicFeedback?.();
    if (document.pointerLockElement === el('game')) notify(muted ? '麦克风已关闭' : '麦克风已开');
  }
  toggleMic?.addEventListener('click', toggleOpenMic);
  talkButton.addEventListener('click', toggleOpenMic);
  function setPttPressed(pressed) {
    const next = Boolean(pressed && selfId && micStatus.mode === 'ptt');
    if (next === pttPressed) return;
    pttPressed = next;
    voice.setPtt(next);
    voice.playCue?.(next ? 'ptt-start' : 'ptt-end');
  }
  for (const button of [ptt, talkButton]) {
    button.addEventListener('pointerdown', e => {
      if (!selfId || micStatus.mode !== 'ptt') return;
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      setPttPressed(true);
    });
    for (const event of ['lostpointercapture', 'pointercancel', 'pointerup']) {
      button.addEventListener(event, () => { if (selfId && micStatus.mode === 'ptt') setPttPressed(false); });
    }
  }
  function releaseTalk() {
    heldTalk=null;
    setPttPressed(false);
  }
  window.addEventListener('keydown',e=>{
    const talk=settings?.key('talk')||'KeyV';
    const isTalk=e.code===talk || (talk.startsWith('Control') && e.code.startsWith('Control'));
    const voiceSelectShortcut = e.target === mode && isTalk && /^Key[A-Z]$/.test(e.code);
    if (!selfId || e.metaKey || e.altKey || document.querySelector('dialog[open]') ||
        window.ticketInventory?.isOpen() || (!voiceSelectShortcut &&
        e.target.closest?.('input,select,textarea,[contenteditable]:not([contenteditable="false"])'))) return;
    if (micStatus.mode === 'open') {
      if ((e.target === toggleMic || e.target === talkButton) && (e.code === 'Enter' || e.code === 'Space')) {
        if (e.repeat) e.preventDefault();
        return;
      }
      if (!isTalk || (e.ctrlKey && !e.code.startsWith('Control') && document.pointerLockElement !== el('game'))) return;
      e.preventDefault();
      if (!e.repeat) toggleOpenMic();
    } else if (isTalk && micStatus.mode === 'ptt') {
      if (voiceSelectShortcut) e.preventDefault();
      heldTalk=e.code;
      if (!e.repeat) setPttPressed(true);
    }
  });
  window.addEventListener('keyup',e=>{if(e.code===heldTalk)releaseTalk();});
  document.addEventListener('cinema-settings-open',releaseTalk);
  window.addEventListener('ticketinventoryopen',({detail})=>{if(detail.open)releaseTalk();});
  window.addEventListener('cinemagearchange', ({detail}) => { if (selfId) send({type:'gear',gear:detail}); });
  window.addEventListener('blur',releaseTalk);
  function unlockAudio() {if (selfId && !listening) voice.resumeAudio();}
  window.addEventListener('pointerdown',unlockAudio,{capture:true});
  window.addEventListener('keydown',unlockAudio,{capture:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)releaseTalk();});
  window.addEventListener('pagehide',()=>{
    leavingPage = true;
    authEpoch++;
    stopScreenShareClient(true);
    stopScreenShareReceiver();
    micDecision?.(false);
    intent=false; connectionEpoch++; clearTimeout(timer); socket?.close(); voice.close();
  });
  window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});
  if (!soloServer()) discover().then(async info=>{
    if (leavingPage) return;
    let joinedHere;
    try {joinedHere=sessionStorage.getItem('cinema-joined-'+info.roomId);} catch {}
    const promptLogin = hasPromptLogin(info.roomId);
    const autoRoom = promptLogin ? null : readAutoRoom(info.roomId);
    requirePrivacy = !info.hideIpOption && (joinedHere === 'private' || Boolean(autoRoom?.hideIP) || hideInput.checked);
    if (!promptLogin && info.authenticated && (joinedHere || autoRoom)) {
      let saved;
      try { saved = sessionStorage.getItem('cinema-admission-mic-'+info.roomId) || savedMicChoice(info.roomId); } catch {}
      if (['off','ptt','open','open-muted'].includes(saved) && !savedMicChoice(info.roomId)) saveMicChoice(info.roomId,saved);
      if (saved === 'open-muted') voice.setMode('open', {startMuted:true});
      else if (saved === 'off' || saved === 'ptt' || saved === 'open') voice.setMode(saved);
      else if (joinedHere) await prepareAdmissionMic(info.roomId);
      else voice.setMode('off');
      if (!leavingPage) {intent=true;connect();}
      return;
    }
    if (!promptLogin && !info.authenticated && info.rememberedName && autoRoom) {
      const joined = await attemptAutoLogin(info, autoRoom).catch(() => false);
      if (joined || leavingPage) return;
    }
    show();
  }).catch(()=>{});
  function claim(seat) {
    if (!selfId) return Promise.resolve(!intent);
    const requestId=String(++counter);
    return new Promise(resolve=>{
      const channel = socket;
      const deadline = setTimeout(()=>{
        if (pending.has(requestId) && channel === socket) channel.close(4000, 'Seat acknowledgement timeout');
      },6000);
      const finish = value => { clearTimeout(deadline); resolve(value); };
      pending.set(requestId,{resolve:finish});
      if (!send({type:'seat',seat,requestId})) {pending.delete(requestId);finish(false);}
    });
  }
  function transmit() {
    if (!selfId || !lastPose || !socket || socket.bufferedAmount > 32000) return;
    lastPose.speech = voice.localLevel();
    send({type:'state',state:lastPose});
    const me = peers.get(selfId);
    if (me) me.state=lastPose;
    renderVoiceOverlay();
    if (dialog.open) renderRoster();
    lastSend=performance.now();
  }
  // The live player and background tabs can suspend the 3D render loop.
  setInterval(()=>{
    if (selfId && performance.now()-lastSend>180) transmit();
  },200);
  function publishDesign() {
    designTimer=null;
    if(!selfId || !pendingDesign)return;
    send({type:'prop-design',design:pendingDesign});
    pendingDesign=null;
    nextDesignAt=performance.now()+550;
  }
  return {claim, voice, avatars:audience.avatars, occupiedByOther(label){return [...peers.values()].some(p=>p.id!==selfId && p.seat===label);},
    setPropDesign(design){
      if(!selfId)return;
      pendingDesign=design;
      if(designTimer)return;
      const delay=nextDesignAt-performance.now();
      if(delay>0)designTimer=setTimeout(publishDesign,delay);
      else publishDesign();
    },
    mark(point){return Boolean(selfId) && send({type:'mark',point});},
    get selfId(){return selfId;}, get memberCount(){return peers.size;}, get online(){return Boolean(selfId);}, get joining(){return intent && !selfId;},
    update(dt,pose,ear) {
      if(!selfId) return;
      lastPose=pose; listener=ear;
      sourcePositions=audience.tick(dt,voice);
      if(performance.now()-lastPositionedAt>45) {
        voice.updateSpatial(listener,sourcePositions);
        lastPositionedAt=performance.now();
      }
      const elapsed = performance.now() - lastSend;
      if (elapsed > 65) transmit();
      else if (elapsed >= 40) {
        // Discrete gestures can use the next slot after the room's 35 ms guard.
        const sent = peers.get(selfId)?.state;
        if (sent && (pose.item !== sent.item || pose.raised !== sent.raised ||
            pose.heldTicket !== sent.heldTicket || pose.ticketShow !== sent.ticketShow ||
            pose.ticketInspect !== sent.ticketInspect)) transmit();
      }
    }
  };
}
