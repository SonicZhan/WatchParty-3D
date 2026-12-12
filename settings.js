'use strict';
(() => {
  const STORAGE = 'guansai.settings.v1';
  const actions = {
    forward: ['向前', 'KeyW'], back: ['向后', 'KeyS'], left: ['向左', 'KeyA'], right: ['向右', 'KeyD'],
    turnLeft: ['向左转头', 'KeyQ'], turnRight: ['向右转头', 'KeyE'], jump: ['跳跃', 'Space'],
    crouch: ['蹲下', 'ControlLeft'], seat: ['与座椅交互', 'KeyF'],
    camera: ['切换镜头', 'KeyC'], cheer: ['欢呼', 'KeyH'], talk: ['语音键', 'KeyV'],
    watch: ['放大 / 返回', 'KeyG'],
    sprint: ['按住疾跑', 'ShiftLeft'], ping: ['标点', 'MouseMiddle']
  };
  const defaultKeys = Object.fromEntries(Object.entries(actions).map(([action, [, code]]) => [action, code]));
  const teams = ['FURIA', 'THE ONE', 'Vitality', 'NAVI', 'Team Spirit', 'FaZe', 'G2', 'MOUZ', 'Falcons', 'The MongolZ', 'TYLOO', 'Lynn Vision'];
  const control = code => code === 'ControlRight' ? 'ControlLeft' : code;
  const legacyKeys = { ...defaultKeys, turnRight: 'KeyE', seat: 'KeyF', camera: 'KeyV', talk: 'KeyT' };
  const previousKeys = { ...defaultKeys, turnRight:'ArrowRight', seat:'KeyE' };
  const canBind = code => /^(?:Key[A-Z]|Digit0|Numpad0|Arrow(?:Up|Right|Down|Left)|Space|Enter|ControlLeft|Shift(?:Left|Right)|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash)$/.test(code);
  const mobile = matchMedia('(pointer: coarse) and (hover: none), (max-width: 700px)').matches;
  const validBinding = (action, code) => canBind(code) || (action === 'ping' && code === 'MouseMiddle');
  const defaultsVisuals = Object.freeze({ material: 'medium', resolution: mobile ? 'native' : '1440', shadows: 'low', atmosphere: mobile ? 'standard' : 'cinematic' });
  // The old default 100% was also serialized on unrelated volume or team changes.
  const legacyScales = [.65, .8, 1.25];
  const frameLimits = [0, 30, 60, 90, 120, 144, 165, 240, 320];
  const visualChoices = { material: ['low', 'medium', 'high'], resolution: ['native', '720', '1080', '1440', '2160'], shadows: ['off', 'low', 'high'], atmosphere: ['off', 'standard', 'cinematic'] };
  const cap = (value, low, high, fallback) => typeof value === 'number' && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : fallback;
  const normalizeTeam = value => typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  const validTeam = team => [...team].length <= 24 && !/[\p{Cc}\p{Cf}]/u.test(team);
  function restore() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(STORAGE)); } catch {}
    const keys = {};
    const used = new Set();
    const previous = saved?.version >= 3 ? null : saved?.version === 2 ? previousKeys : legacyKeys;
    for (const action of Object.keys(actions)) {
      const code = control(saved?.keys?.[action]);
      if (!validBinding(action, code) || used.has(code) || code === previous?.[action]) continue;
      keys[action] = code;
      used.add(code);
    }
    for (const action of Object.keys(actions)) {
      const code = defaultKeys[action];
      if (keys[action] || used.has(code)) continue;
      keys[action] = code;
      used.add(code);
    }
    const spareKeys = [...'ZXUIMOPNJKLYABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => 'Key' + letter);
    for (const action of Object.keys(actions)) {
      if (keys[action]) continue;
      const alternate = action === 'sprint' ? 'ShiftRight' : previous?.[action];
      const code = [alternate, legacyKeys[action], ...spareKeys].find(candidate => validBinding(action,candidate) && !used.has(candidate));
      keys[action] = code;
      used.add(code);
    }
    const visuals = Object.fromEntries(Object.entries(visualChoices).map(([name, choices]) =>
      [name, choices.includes(saved?.visuals?.[name]) ? saved.visuals[name] : defaultsVisuals[name]]));
    const legacyScale = saved?.visuals?.renderScale;
    if (legacyScales.includes(legacyScale) && (!saved.visuals.resolution || saved.visuals.resolution === 'legacy')) {
      visuals.resolution = 'legacy';
      visuals.renderScale = legacyScale;
    }
    const legacyMatchDefault = ((!saved?.version || saved.version < 4) && saved?.matchVolume === 65)
      || (saved?.version === 4 && saved?.matchVolume === 15);
    return {
      version: 6,
      showFps: saved?.showFps === true,
      noiseSuppression: saved?.noiseSuppression !== false,
      spatialAudio: saved?.spatialAudio !== false,
      deafened: saved?.deafened === true,
      micDeviceId: typeof saved?.micDeviceId === 'string' && saved.micDeviceId.length <= 256 ? saved.micDeviceId : '',
      speakerDeviceId: typeof saved?.speakerDeviceId === 'string' && saved.speakerDeviceId.length <= 256 ? saved.speakerDeviceId : '',
      vsync: saved?.vsync !== false,
      frameLimit: ((!saved?.version || saved.version < 6) && saved?.frameLimit === 144) ? 0 : (frameLimits.includes(saved?.frameLimit) ? saved.frameLimit : 0),
      keys: Object.freeze(keys),
      visuals: Object.freeze(visuals),
      // Previous defaults (65% before v4, 15% in v4) were also serialized on unrelated setting changes.
      matchVolume: cap(legacyMatchDefault ? undefined : saved?.matchVolume, 0, 100, 10),
      sfxVolume: cap(saved?.sfxVolume, 0, 100, 10),
      mouseSensitivity: cap(saved?.mouseSensitivity, .25, 2.5, 1),
      screenBandwidthMbps: cap(saved?.screenBandwidthMbps, 7.5, 100, 15),
      screenBitrateMbps: cap(saved?.screenBitrateMbps, 1.5, 10, 2.5),
      screenPreset: ['1080p30', '1080p60', '1440p30'].includes(saved?.screenPreset) ? saved.screenPreset : '1080p30',
      screenQualityMode: saved?.screenQualityMode === 'motion' ? 'motion' : 'detail',
      team: validTeam(normalizeTeam(saved?.team)) ? normalizeTeam(saved?.team) || 'none' : 'none',
      choseTeam: saved?.choseTeam === true || Boolean(saved?.team && saved.team !== 'none' && validTeam(normalizeTeam(saved.team))),
      avatarColor: /^#[0-9a-f]{6}$/i.test(saved?.avatarColor) ? saved.avatarColor.toLowerCase() : '#15baa5',
      peerVolumes: Object.freeze(Object.fromEntries(Object.entries(saved?.peerVolumes ?? {})
        .filter(([id]) => id.length > 0 && id.length <= 128).slice(0, 120)
        .map(([id, volume]) => [id, cap(volume, 0, 200, 100)])))
    };
  }

  let state = Object.freeze(restore());
  let members = [];
  let binding = null;
  let returnFocus;
  const subscribers = new Set();
  const $ = id => document.getElementById(id);
  const dialog = $('settings-dialog');
  const openButton = $('open-settings');
  const bindingStatus = $('settings-binding-status');
  const saveStatus = $('settings-save-status');
  const matchVolume = $('settings-match-volume');
  const sfxVolume = $('settings-sfx-volume');
  const sensitivity = $('settings-sensitivity');
  const screenBandwidth = $('screen-share-bandwidth');
  const screenBitrate = $('screen-share-bitrate');
  const screenPreset = $('screen-share-preset');
  const screenQuality = $('screen-share-quality');
  if (screenPreset) {
    screenPreset.value = state.screenPreset;
    screenPreset.addEventListener('change', () => update({ screenPreset: screenPreset.value }));
  }
  if (screenQuality) {
    screenQuality.value = state.screenQualityMode;
    screenQuality.addEventListener('change', () => update({ screenQualityMode: screenQuality.value }));
  }
  const team = $('settings-team');
  const customTeam = $('settings-custom-team');
  const teamError = $('settings-team-error');
  const tabs = [...dialog.querySelectorAll('[role=tab]')];
  const keyButtons = new Map();
  const showFps = $('settings-show-fps');
  const noiseSuppression = $('settings-noise-suppression');
  noiseSuppression.value = state.noiseSuppression ? 'on' : 'off';
  noiseSuppression.addEventListener('change', () => update({noiseSuppression:noiseSuppression.value === 'on'}));
  const spatialAudio = $('settings-spatial-audio');
  if (spatialAudio) {
    spatialAudio.value = state.spatialAudio ? 'on' : 'off';
    spatialAudio.addEventListener('change', () => update({spatialAudio:spatialAudio.value === 'on'}));
  }
  const deafenBtn = $('settings-deafen');
  function renderDeafen() {
    if (!deafenBtn) return;
    deafenBtn.setAttribute('aria-pressed', String(state.deafened));
    deafenBtn.textContent = state.deafened ? '已静音收听（点击恢复）' : '耳机收听中（点击一键静音）';
  }
  renderDeafen();
  deafenBtn?.addEventListener('click', () => {
    update({deafened:!state.deafened});
    renderDeafen();
  });
  const micDeviceSelect = $('settings-mic-device');
  const speakerDeviceSelect = $('settings-speaker-device');
  const refreshDevicesBtn = $('settings-refresh-devices');
  const canSetSinkId = typeof Audio === 'function' && typeof Audio.prototype?.setSinkId === 'function';
  function populateDeviceSelect(select, devices, selectedId, fallbackLabel, unsupportedText = '') {
    if (!select) return;
    select.replaceChildren();
    if (unsupportedText) {
      select.add(new Option(unsupportedText, ''));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    select.add(new Option(fallbackLabel, ''));
    let seenSelected = !selectedId;
    devices.forEach((dev, idx) => {
      if (!dev.deviceId) return;
      const label = dev.label || `${fallbackLabel} ${idx + 1}`;
      select.add(new Option(label, dev.deviceId));
      if (dev.deviceId === selectedId) seenSelected = true;
    });
    if (!seenSelected && selectedId) {
      select.add(new Option('已保存设备（未连接）', selectedId));
    }
    select.value = selectedId || '';
  }
  async function refreshAudioDevices() {
    if (!micDeviceSelect && !speakerDeviceSelect) return;
    let list = [];
    if (navigator.mediaDevices?.enumerateDevices) {
      try { list = await navigator.mediaDevices.enumerateDevices(); } catch {}
    }
    populateDeviceSelect(
      micDeviceSelect,
      list.filter(d => d.kind === 'audioinput'),
      state.micDeviceId,
      '系统默认麦克风'
    );
    populateDeviceSelect(
      speakerDeviceSelect,
      list.filter(d => d.kind === 'audiooutput'),
      state.speakerDeviceId,
      '系统默认扬声器',
      canSetSinkId ? '' : '当前浏览器不支持切换输出设备'
    );
  }
  micDeviceSelect?.addEventListener('change', () => update({micDeviceId:micDeviceSelect.value}));
  speakerDeviceSelect?.addEventListener('change', () => update({speakerDeviceId:speakerDeviceSelect.value}));
  refreshDevicesBtn?.addEventListener('click', () => void refreshAudioDevices());
  try { navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshAudioDevices()); } catch {}
  void refreshAudioDevices();

  const micMeter = $('settings-mic-meter');
  const micMeterFill = $('settings-mic-meter-fill');
  let micMeterRaf = 0;
  function stopMicMeter() {
    if (micMeterRaf) {
      cancelAnimationFrame(micMeterRaf);
      micMeterRaf = 0;
    }
    if (micMeterFill) micMeterFill.style.width = '0%';
    micMeter?.setAttribute('aria-valuenow', '0');
  }
  function tickMicMeter() {
    if (!dialog.open) { stopMicMeter(); return; }
    const raw = Number(window.cinemaVoiceLevel?.() || 0);
    const pct = Math.max(0, Math.min(100, Math.round(raw * 100)));
    if (micMeterFill) micMeterFill.style.width = pct + '%';
    micMeter?.setAttribute('aria-valuenow', String(pct));
    micMeterRaf = requestAnimationFrame(tickMicMeter);
  }
  function startMicMeter() {
    if (micMeter && !micMeterRaf) micMeterRaf = requestAnimationFrame(tickMicMeter);
  }
  showFps.checked = state.showFps;
  showFps.addEventListener('change', () => update({showFps:showFps.checked}));
  const vsync = $('settings-vsync');
  vsync.checked = state.vsync;
  vsync.addEventListener('change', () => update({vsync:vsync.checked}));
  const frameLimit = $('settings-frame-limit');
  for (const fps of frameLimits) frameLimit.add(new Option(fps ? fps + ' FPS' : '不限帧 · 跟随刷新率', String(fps)));
  frameLimit.value = String(state.frameLimit);
  frameLimit.addEventListener('change', () => update({frameLimit:Number(frameLimit.value)}));
  for (const [id, name] of [['settings-material', 'material'], ['settings-resolution', 'resolution'], ['settings-shadows', 'shadows'], ['settings-atmosphere', 'atmosphere']]) {
    const select = $(id);
    if (name === 'resolution' && state.visuals.resolution === 'legacy') {
      select.add(new Option('沿用旧设置 · ' + Math.round(state.visuals.renderScale * 100) + '%', 'legacy'));
    }
    select.value = state.visuals[name];
    select.addEventListener('change', () => {
      const value = select.value;
      if (visualChoices[name].includes(value)) {
        const visuals = { ...state.visuals, [name]: value };
        if (name === 'resolution') {
          delete visuals.renderScale;
          select.querySelector('option[value="legacy"]')?.remove();
        }
        update({ visuals: Object.freeze(visuals) });
      }
    });
  }

  function update(change) {
    state = Object.freeze({ ...state, ...change });
    try {
      localStorage.setItem(STORAGE, JSON.stringify(state));
      saveStatus.textContent = '已保存';
      saveStatus.removeAttribute('data-visible');
    } catch {
      saveStatus.textContent = '本次有效，浏览器存储不可用';
      saveStatus.setAttribute('data-visible', '');
    }
    for (const listener of subscribers) listener(state);
  }

  function keyName(code) {
    const labels = {
      Space: '空格', Enter: 'Enter', ControlLeft: 'Ctrl', ShiftLeft: '左 Shift', ShiftRight: '右 Shift', MouseMiddle: '鼠标中键',
      Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
      ArrowUp: '↑', ArrowRight: '→', ArrowDown: '↓', ArrowLeft: '←'
    };
    return labels[code] || code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, '数字键 ');
  }

  function updateKeyLabels() {
    for (const [action, { button, key }] of keyButtons) {
      const name = keyName(state.keys[action]);
      key.textContent = binding === action ? '请按键…' : name;
      button.setAttribute('aria-label', actions[action][0] + '，当前键位 ' + name);
      button.setAttribute('aria-pressed', String(binding === action));
    }
    for (const [selector, action] of Object.entries({
      '#watch-toggle kbd': 'watch', '#watch-exit-hint kbd': 'watch',
      '#sit kbd': 'seat', '#cheer kbd': 'cheer', '#crouch kbd': 'crouch', '#jump kbd': 'jump', '#talk kbd': 'talk'
    })) {
      const label = document.querySelector(selector);
      if (label) label.textContent = keyName(state.keys[action]);
    }
    const voicePtt = document.querySelector('#voice-mode [value=ptt]');
    if (voicePtt) voicePtt.textContent = '按住 ' + keyName(state.keys.talk) + ' 说话';
    const voiceOpen = document.querySelector('#voice-mode [value=open]');
    if (voiceOpen) voiceOpen.textContent = '自由麦（' + keyName(state.keys.talk) + ' 切换）';
    const movement = ['forward', 'left', 'back', 'right'].map(action => keyName(state.keys[action])).join(' ');
    const hints = [
      [movement, '移动'], [keyName(state.keys.sprint), '按住疾跑'], [keyName(state.keys.seat), '起坐'], [keyName(state.keys.camera), '镜头'],
      [keyName(state.keys.ping), '标点'], ['F2', '设置'], ['Esc', '退出']
    ];
    const hintBar = document.querySelector('.play-keys');
    if (hintBar) hintBar.textContent = hints.map(([key, label]) => key + ' ' + label).join('　');
    const canvas = $('game');
    if (canvas) canvas.setAttribute('aria-label', 'NFT1 大影厅。' + hints.map(([key, label]) => key + ' ' + label).join('，') + '，Tab 物品栏。');
    const footerMove = $('settings-footer-move');
    const footerWatch = $('settings-footer-watch');
    if (footerMove) footerMove.textContent = movement + ' 移动 · ' + keyName(state.keys.sprint) + ' 按住疾跑 · ' + keyName(state.keys.crouch) + ' 蹲下 · ' + keyName(state.keys.jump) + ' 跳跃';
    if (footerWatch) footerWatch.textContent = keyName(state.keys.watch) + ' 放大 / 返回';
  }

  function showBindingNotice(message = '') {
    bindingStatus.textContent = message;
    bindingStatus.hidden = !message;
  }

  function finishBinding(message) {
    binding = null;
    updateKeyLabels();
    showBindingNotice(message);
  }

  const keyRows = document.createDocumentFragment();
  for (const [action, [label]] of Object.entries(actions)) {
    const name = document.createElement('span');
    name.className = 'settings-binding-name';
    name.textContent = label;
    const button = document.createElement('button');
    button.className = 'settings-binding';
    button.type = 'button';
    const key = document.createElement('span');
    key.className = 'settings-keycap';
    button.addEventListener('click', () => {
      binding = binding === action ? null : action;
      updateKeyLabels();
      showBindingNotice(binding === 'ping' ? '按键盘键或鼠标中键设置标点，Esc 取消。' :
        binding ? '正在修改' + label + '。按新键，Esc 取消。' : '');
    });
    keyButtons.set(action, { button, key });
    button.append(name, key);
    keyRows.append(button);
  }
  $('settings-bindings').append(keyRows);
  updateKeyLabels();
  $('settings-reset-keys').addEventListener('click', () => {
    update({ keys: Object.freeze({ ...defaultKeys }) });
    finishBinding();
    if (!saveStatus.hasAttribute('data-visible')) {
      saveStatus.textContent = '已恢复默认键位';
      saveStatus.setAttribute('data-visible', '');
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (binding) finishBinding();
      else dialog.close();
      return;
    }
    if (!binding) return;
    if (event.code === 'Tab') {
      finishBinding();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || event.isComposing) return;
    const code = control(event.code);
    if (!canBind(code) || event.altKey || event.metaKey ||
        (event.ctrlKey && code !== 'ControlLeft') || (event.shiftKey && !code.startsWith('Shift'))) {
      showBindingNotice('这个键不可绑定，请选择其他键。');
      return;
    }
    assignBinding(code);
  }, true);
  dialog.addEventListener('pointerdown', event => {
    if (binding !== 'ping' || event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    assignBinding('MouseMiddle');
  }, true);
  function assignBinding(code) {
    const conflict = Object.keys(actions).find(action => action !== binding && state.keys[action] === code);
    if (conflict) {
      showBindingNotice(keyName(code) + ' 已用于' + actions[conflict][0] + '，请选择其他键。');
      return;
    }
    update({ keys: Object.freeze({ ...state.keys, [binding]: code }) });
    finishBinding();
  }

  function selectTab(selected) {
    if (selected.getAttribute('aria-selected') === 'true') return;
    finishBinding();
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !active;
    }
    const panel = $(selected.getAttribute('aria-controls'));
    document.dispatchEvent(new CustomEvent('cinema-settings-tab', { bubbles: true, detail: { panel } }));
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
        : step ? tabs[(index + step + tabs.length) % tabs.length] : null;
      if (!target) return;
      event.preventDefault();
      selectTab(target);
      target.focus();
    });
  });

  function fillRange(input) {
    const ratio = (+input.value - +input.min) / (+input.max - +input.min);
    input.style.setProperty('--range-fill', (ratio * 100) + '%');
  }
  function updateVolumes() {
    matchVolume.value = state.matchVolume;
    $('settings-match-value').textContent = state.matchVolume + '%';
    if (sfxVolume) {
      sfxVolume.value = state.sfxVolume;
      const sfxOut = $('settings-sfx-value');
      if (sfxOut) sfxOut.textContent = state.sfxVolume + '%';
      fillRange(sfxVolume);
    }
    sensitivity.value = state.mouseSensitivity;
    $('settings-sensitivity-value').textContent = state.mouseSensitivity.toFixed(2) + '×';
    fillRange(matchVolume);
    fillRange(sensitivity);
    if (screenBandwidth) {
      screenBandwidth.value = state.screenBandwidthMbps;
      $('screen-share-bandwidth-value').textContent = state.screenBandwidthMbps.toFixed(1) + ' Mbps';
      fillRange(screenBandwidth);
    }
    if (screenBitrate) {
      screenBitrate.value = state.screenBitrateMbps;
      $('screen-share-bitrate-value').textContent = state.screenBitrateMbps.toFixed(1) + ' Mbps';
      fillRange(screenBitrate);
    }
  }
  matchVolume.addEventListener('input', () => {
    update({ matchVolume: +matchVolume.value });
    updateVolumes();
  });
  sfxVolume?.addEventListener('input', () => {
    update({ sfxVolume: +sfxVolume.value });
    updateVolumes();
  });
  sensitivity.addEventListener('input', () => {
    update({ mouseSensitivity: +sensitivity.value });
    updateVolumes();
  });
  screenBandwidth?.addEventListener('input', () => {
    update({ screenBandwidthMbps: cap(+screenBandwidth.value, 7.5, 100, 15) });
    updateVolumes();
  });
  screenBitrate?.addEventListener('input', () => {
    update({ screenBitrateMbps: cap(+screenBitrate.value, 1.5, 10, 2.5) });
    updateVolumes();
  });
  updateVolumes();

  function peerVolume(id) {
    return Object.hasOwn(state.peerVolumes, id) ? state.peerVolumes[id] : 100;
  }
  function setPeers(peers) {
    const next = peers.filter(peer => typeof peer.id === 'string' && peer.id.length > 0 && peer.id.length <= 128);
    if (next.length === members.length && next.every((peer, index) => peer.id === members[index].id && peer.name === members[index].name)) return;
    members = next.map(({id, name}) => ({id, name}));
    const rows = members.map(({id, name}, index) => {
      const row = document.createElement('div');
      row.className = 'settings-peer';
      const input = document.createElement('input');
      input.id = 'settings-peer-' + index;
      input.type = 'range';
      input.className = 'uiverse-range';
      input.min = 0;
      input.max = 200;
      input.value = peerVolume(id);
      fillRange(input);
      const label = document.createElement('label');
      label.className = 'settings-label';
      label.htmlFor = input.id;
      const icon = document.createElement('img');
      icon.src = 'vendor/ticket/headset.png';
      icon.alt = '';
      const text = document.createElement('span');
      text.textContent = name;
      const output = document.createElement('output');
      output.textContent = input.value + '%';
      output.htmlFor = input.id;
      input.addEventListener('input', () => {
        const entries = Object.entries(state.peerVolumes).filter(([key]) => key !== id).slice(-119);
        update({ peerVolumes: Object.freeze(Object.fromEntries([...entries, [id, +input.value]])) });
        output.textContent = input.value + '%';
        fillRange(input);
      });
      label.append(icon, text);
      row.append(label, input, output);
      return row;
    });
    $('settings-peers').replaceChildren(...rows);
    $('settings-no-peers').hidden = members.length > 0;
  }

  const customOption = '__custom__';
  team.add(new Option('不选战队', 'none'));
  for (const name of teams) team.add(new Option(name, name));
  team.add(new Option('自定义战队…', customOption));
  function refreshProfileControls() {
    team.value = state.team === 'none' || teams.includes(state.team) ? state.team : customOption;
    customTeam.value = team.value === customOption ? state.team : '';
    $('settings-custom-row').hidden = team.value !== customOption;
    $('settings-avatar-color').value = state.avatarColor;
  }
  refreshProfileControls();
  $('settings-avatar-color').addEventListener('change', e => update({avatarColor:e.target.value}));
  team.addEventListener('change', () => {
    const custom = team.value === customOption;
    $('settings-custom-row').hidden = !custom;
    if (custom) customTeam.focus();
    else {
      clearTeamError();
      update({ team: team.value, choseTeam:true });
    }
  });
  function clearTeamError() {
    customTeam.removeAttribute('aria-invalid');
    teamError.hidden = true;
    teamError.textContent = '';
  }
  function updateCustomTeam() {
    const value = normalizeTeam(customTeam.value);
    if (!validTeam(value)) {
      customTeam.setAttribute('aria-invalid', 'true');
      teamError.textContent = '队名最多 24 字，且不能包含控制字符。';
      teamError.hidden = false;
      return false;
    }
    clearTeamError();
    const next = value || 'none';
    if (next !== state.team) update({ team: next, choseTeam:true });
    return true;
  }
  customTeam.addEventListener('input', event => {
    if (!event.isComposing) updateCustomTeam();
  });
  customTeam.addEventListener('compositionend', updateCustomTeam);
  customTeam.addEventListener('blur', () => {
    if (team.value === customOption && updateCustomTeam()) {
      customTeam.value = normalizeTeam(customTeam.value);
    }
  });

  const adminDialog = $('room-admin-dialog');
  const adminUnlock = $('room-admin-unlock');
  const adminChannelForm = $('room-admin-channel-form');
  const adminTools = $('room-admin-tools');
  const adminPassword = $('room-admin-password');
  const adminChannel = $('room-admin-channel');
  const adminCustomFields = $('room-admin-custom-fields');
  const adminCustomType = $('room-admin-custom-type');
  const adminCustomUrl = $('room-admin-custom-url');
  const adminCustomLabel = $('room-admin-custom-label');
  const adminMembersList = $('room-admin-members');
  const adminMuteAll = $('room-admin-mute-all');
  const adminRefresh = $('room-admin-refresh');
  const adminAnnounceForm = $('room-admin-announce-form');
  const adminAnnounceInput = $('room-admin-announce-input');
  const adminAnnounceClear = $('room-admin-announce-clear');
  const adminCapacityForm = $('room-admin-capacity-form');
  const adminCapacityInput = $('room-admin-capacity-input');
  const adminRoomPasswordForm = $('room-admin-room-password-form');
  const adminNewPassword = $('room-admin-new-password');
  const adminStatus = $('room-admin-status');
  const roomChannels = ['zh','zh-official','en','huya','bili1883358196','custom'];
  let adminQueue = Promise.resolve();
  let adminVisit = 0, adminOpen = false, adminBusy = false, adminUnlocked = false, channelRevision = 0;
  let confirmedChannel = 'zh';
  let adminMembers = [];
  let adminAllMuted = false;

  function syncCustomFields() {
    if (!adminCustomFields) return;
    adminCustomFields.hidden = adminChannel.value !== 'custom';
  }
  function applyCustomSnapshot(customStream) {
    if (!customStream || !adminCustomType || !adminCustomUrl || !adminCustomLabel) return;
    if (customStream.type) adminCustomType.value = customStream.type;
    adminCustomUrl.value = customStream.url || '';
    adminCustomLabel.value = customStream.label || '';
  }
  function renderAdminMembers() {
    if (!adminMembersList) return;
    adminMembersList.replaceChildren();
    if (!adminMembers.length) {
      const empty = document.createElement('li');
      empty.className = 'room-admin-empty';
      empty.textContent = '当前房内暂无其他成员信息';
      adminMembersList.append(empty);
      return;
    }
    for (const member of adminMembers) {
      const li = document.createElement('li');
      li.className = 'room-admin-member';
      const info = document.createElement('span');
      info.className = 'room-admin-member-info';
      const tags = [member.seat || '站立', member.muted ? '已禁麦' : (member.micOpen ? '麦开' : '闭麦')].join(' · ');
      info.textContent = `${member.name} (${tags})`;
      const actionsBox = document.createElement('div');
      actionsBox.className = 'room-admin-member-actions';
      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.dataset.action = 'mute';
      muteBtn.dataset.memberId = member.id;
      muteBtn.dataset.muted = String(Boolean(member.muted));
      muteBtn.textContent = member.muted ? '解禁' : '禁麦';
      muteBtn.disabled = adminBusy;
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.dataset.action = 'kick';
      kickBtn.dataset.memberId = member.id;
      kickBtn.textContent = '踢出';
      kickBtn.disabled = adminBusy;
      actionsBox.append(muteBtn, kickBtn);
      li.append(info, actionsBox);
      adminMembersList.append(li);
    }
  }
  function renderAdmin() {
    adminUnlock.hidden = adminUnlocked;
    adminChannelForm.hidden = !adminUnlocked;
    if (adminTools) adminTools.hidden = !adminUnlocked;
    syncCustomFields();
    $('room-admin-verify').disabled = adminBusy;
    $('room-admin-apply').disabled = adminBusy;
    const lockBtn = $('room-admin-lock');
    if (lockBtn) lockBtn.disabled = adminBusy;
    adminChannel.disabled = adminBusy;
    if (adminCustomType) adminCustomType.disabled = adminBusy;
    if (adminCustomUrl) adminCustomUrl.disabled = adminBusy;
    if (adminCustomLabel) adminCustomLabel.disabled = adminBusy;
    if (adminMuteAll) {
      adminMuteAll.disabled = adminBusy;
      adminMuteAll.textContent = adminAllMuted ? '解除全员禁麦' : '全员禁麦';
    }
    if (adminRefresh) adminRefresh.disabled = adminBusy;
    if ($('room-admin-announce-send')) $('room-admin-announce-send').disabled = adminBusy;
    if (adminAnnounceClear) adminAnnounceClear.disabled = adminBusy;
    if ($('room-admin-capacity-apply')) $('room-admin-capacity-apply').disabled = adminBusy;
    if ($('room-admin-password-apply')) $('room-admin-password-apply').disabled = adminBusy;
    renderAdminMembers();
  }
  adminChannel.addEventListener('change', syncCustomFields);
  function postAdmin(action, data) {
    return fetch(`/api/admin/${action}`, {method:'POST', credentials:'include',
      headers:{'content-type':'application/json'}, body:JSON.stringify(data), signal:AbortSignal.timeout(8000)});
  }
  function syncAdminStateSnapshot(result, revision, respectRevision = true) {
    const revMatches = !respectRevision || revision === channelRevision;
    if (roomChannels.includes(result.channel) && revMatches) {
      confirmedChannel = result.channel;
      adminChannel.value = confirmedChannel;
    }
    const editingCustom = [adminCustomType, adminCustomUrl, adminCustomLabel].includes(document.activeElement);
    if (result.customStream && revMatches && !editingCustom) applyCustomSnapshot(result.customStream);
    if (Array.isArray(result.members)) adminMembers = result.members;
    if (Number.isInteger(result.capacity) && adminCapacityInput) adminCapacityInput.value = String(result.capacity);
    if (result.announcement !== undefined && adminAnnounceInput && document.activeElement !== adminAnnounceInput) {
      adminAnnounceInput.value = result.announcement?.text || '';
    }
  }
  function checkAdminStatus() {
    const visit = adminVisit;
    const revision = channelRevision;
    const current = () => visit === adminVisit && adminDialog.open;
    adminBusy = true;
    renderAdmin();
    adminQueue = adminQueue.then(async () => {
      if (!current()) return;
      try {
        const response = await fetch('/api/admin/status', {method:'GET', credentials:'include', cache:'no-store', signal:AbortSignal.timeout(8000)});
        if (!current() || !response.ok) return;
        const result = await response.json();
        if (!current() || !result.ok) return;
        adminUnlocked = Boolean(result.unlocked);
        syncAdminStateSnapshot(result, revision, true);
        adminStatus.textContent = '';
      } catch {
        /* Stay on unlock form if status check fails. */
      } finally {
        if (current()) {
          adminBusy = false;
          renderAdmin();
          if (adminUnlocked) adminChannel.focus();
          else adminPassword.focus();
        }
      }
    });
  }
  function administer(action, data) {
    if (adminBusy || !adminDialog.open) return;
    const visit = adminVisit;
    const revision = channelRevision;
    const current = () => visit === adminVisit && adminDialog.open;
    adminBusy = true;
    renderAdmin();
    const busyLabels = {
      unlock:'正在验证…', lock:'正在退出管理员…', channel:'正在切换…',
      kick:'正在移除成员…', mute:'正在更新麦位权限…', announce:'正在更新公告…',
      capacity:'正在保存人数上限…', password:'正在更新房间密码…'
    };
    adminStatus.textContent = busyLabels[action] || '正在处理…';
    adminQueue = adminQueue.then(async () => {
      if (!current()) return;
      try {
        const response = await postAdmin(action,data);
        if (!current()) return;
        if (response.status === 429) {
          adminStatus.textContent = '操作过于频繁，请稍后重试。';
          return;
        }
        if (response.status === 401 || response.status === 403) {
          adminUnlocked = false;
          renderAdmin();
          adminPassword.focus();
          adminStatus.textContent = action !== 'unlock' ? '管理员验证已失效，请重新验证。' :
            response.status === 401 ? '管理员密码不正确，请重试。' : '当前房间无法验证管理员身份。';
          return;
        }
        if (response.status === 400 || response.status === 404) {
          const err = await response.json().catch(() => ({}));
          const errorLabels = {
            invalid_custom_stream:'自定义直播源格式或地址无效，请检查虎牙/B站房号或 https:// 链接。',
            cannot_kick_self:'不能踢出自己。',
            cannot_mute_self:'不能对自己执行管理员禁麦。',
            member_not_found:'该成员已离开房间。',
            announcement_too_long:'公告最多 120 字。',
            invalid_capacity:'房间人数上限需为 1–50 的整数。',
            invalid_password:'房间密码须为 8 位以上有效字符。'
          };
          adminStatus.textContent = errorLabels[err.error] || '请求参数无效，请检查输入。';
          return;
        }
        if (!response.ok) throw Error('Admin request failed');
        const result = await response.json();
        if (!current()) return;
        const hasChannel = roomChannels.includes(result.channel);
        if (!result.ok || (action === 'channel' && !hasChannel)) throw Error('Invalid admin response');
        if (hasChannel && revision === channelRevision) confirmedChannel = result.channel;
        adminChannel.value = confirmedChannel;
        syncAdminStateSnapshot(result, revision, true);
        if (action === 'unlock') {
          adminUnlocked = true;
          adminStatus.textContent = '已解锁（本机当前账号后续免密）';
        } else if (action === 'lock') {
          adminUnlocked = false;
          adminStatus.textContent = '已取消本机管理员免密。';
        } else if (action === 'channel') {
          adminStatus.textContent = '已切换全房直播频道。';
        } else if (action === 'kick') {
          adminStatus.textContent = '已将该成员移出房间。';
        } else if (action === 'mute') {
          if (data?.all) adminAllMuted = Boolean(data.muted);
          adminStatus.textContent = data?.all ? (data.muted ? '已全员禁麦。' : '已解除全员禁麦。') : (data?.muted ? '已禁麦该成员。' : '已解除该成员禁麦。');
        } else if (action === 'announce') {
          if (adminAnnounceInput) adminAnnounceInput.value = result.announcement?.text || '';
          adminStatus.textContent = result.announcement ? '已发布全房公告。' : '已清除全房公告。';
        } else if (action === 'capacity') {
          adminStatus.textContent = `已更新房间人数上限为 ${result.capacity} 人。`;
        } else if (action === 'password') {
          if (adminNewPassword) adminNewPassword.value = '';
          adminStatus.textContent = '已更新房间密码，新密码对后续登录生效。';
        }
      } catch {
        if (current()) adminStatus.textContent = '房间服务暂时无法完成操作，请重试。';
      } finally {
        if (current()) {
          adminBusy = false;
          renderAdmin();
          if (action === 'unlock' && adminUnlocked) adminChannel.focus();
          if (action === 'lock' && !adminUnlocked) adminPassword.focus();
        }
      }
    });
  }
  $('open-room-admin').addEventListener('click', () => {
    if (adminDialog.open) return;
    if (roomChannels.includes(window.cinemaRoomChannel)) confirmedChannel = window.cinemaRoomChannel;
    adminChannel.value = confirmedChannel;
    if (window.cinemaCustomStream) applyCustomSnapshot(window.cinemaCustomStream);
    adminStatus.textContent = '';
    renderAdmin();
    adminDialog.showModal();
    adminOpen = true;
    checkAdminStatus();
  });
  function endAdminVisit() {
    if (!adminOpen) return;
    adminOpen = false;
    adminVisit++;
    adminPassword.value = '';
    if (adminNewPassword) adminNewPassword.value = '';
    adminStatus.textContent = '';
    adminBusy = false;
    renderAdmin();
  }
  $('room-admin-lock')?.addEventListener('click', () => {
    if (adminUnlocked && !adminBusy) void administer('lock', {});
  });
  adminRefresh?.addEventListener('click', () => {
    if (adminUnlocked && !adminBusy) checkAdminStatus();
  });
  adminMuteAll?.addEventListener('click', () => {
    if (adminUnlocked && !adminBusy) void administer('mute', { all:true, muted:!adminAllMuted });
  });
  adminMembersList?.addEventListener('click', event => {
    const btn = event.target.closest('button[data-action]');
    if (!btn || !adminUnlocked || adminBusy) return;
    const memberId = btn.dataset.memberId;
    if (btn.dataset.action === 'kick') {
      void administer('kick', { memberId });
    } else if (btn.dataset.action === 'mute') {
      void administer('mute', { memberId, muted: btn.dataset.muted !== 'true' });
    }
  });
  adminAnnounceForm?.addEventListener('submit', event => {
    event.preventDefault();
    if (!adminUnlocked || adminBusy) return;
    void administer('announce', { text: adminAnnounceInput?.value || '' });
  });
  adminAnnounceClear?.addEventListener('click', () => {
    if (!adminUnlocked || adminBusy) return;
    void administer('announce', { text: '' });
  });
  adminCapacityForm?.addEventListener('submit', event => {
    event.preventDefault();
    if (!adminUnlocked || adminBusy) return;
    void administer('capacity', { capacity: Number(adminCapacityInput?.value) });
  });
  adminRoomPasswordForm?.addEventListener('submit', event => {
    event.preventDefault();
    if (!adminUnlocked || adminBusy || !adminNewPassword?.value) return;
    void administer('password', { password: adminNewPassword.value });
  });
  function closeAdmin() {
    adminDialog.close();
    endAdminVisit();
  }
  $('room-admin-close').addEventListener('click', closeAdmin);
  adminDialog.addEventListener('cancel', closeAdmin);
  adminDialog.addEventListener('close', () => {
    if (!adminDialog.open) endAdminVisit();
  });
  adminUnlock.addEventListener('submit', event => {
    event.preventDefault();
    if (adminUnlocked || adminBusy || !adminPassword.value) return;
    const password = adminPassword.value;
    adminPassword.value = '';
    void administer('unlock',{password});
  });
  adminChannelForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!adminUnlocked || !roomChannels.includes(adminChannel.value)) return;
    if (adminChannel.value === 'custom') {
      const url = (adminCustomUrl?.value || '').trim();
      if (!url) {
        adminStatus.textContent = '请输入自定义直播间号或流地址。';
        adminCustomUrl?.focus();
        return;
      }
      void administer('channel', {
        channel:'custom',
        customStream:{
          type:adminCustomType?.value || 'hls',
          url,
          label:(adminCustomLabel?.value || '').trim()
        }
      });
      return;
    }
    void administer('channel',{channel:adminChannel.value});
  });
  window.addEventListener('cinema-room-channel', event => {
    if (!roomChannels.includes(event.detail?.channel)) return;
    channelRevision++;
    confirmedChannel = event.detail.channel;
    adminChannel.value = confirmedChannel;
    if (event.detail.customStream) applyCustomSnapshot(event.detail.customStream);
    syncCustomFields();
  });

  function open(focusAfterClose = document.activeElement) {
    if (dialog.open) return;
    returnFocus = focusAfterClose;
    if (document.pointerLockElement) document.exitPointerLock();
    dialog.showModal();
    void refreshAudioDevices();
    startMicMeter();
    document.dispatchEvent(new Event('cinema-settings-open', { bubbles: true }));
    tabs.find(tab => tab.getAttribute('aria-selected') === 'true').focus();
  }
  openButton.addEventListener('click', event => open(event.detail > 0 ? $('game') : openButton));
  $('hud-settings').addEventListener('click', () => open($('game')));
  $('action-settings')?.addEventListener('click', () => open($('game')));
  $('settings-fullscreen').addEventListener('click', () => {
    dialog.close();
    $('immersive').click();
  });
  $('fullscreen-settings').addEventListener('click', () => open($('game')));
  window.addEventListener('keydown', event => {
    if (event.code !== 'F2' || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
        dialog.open || document.querySelector('dialog[open]') ||
        event.target.closest?.('input, select, textarea, [contenteditable=true]')) return;
    event.preventDefault();
    open($('game'));
  });
  $('settings-close').addEventListener('click', () => dialog.close());
  $('settings-done').addEventListener('click', () => {
    if (team.value === customOption && !updateCustomTeam()) {
      selectTab($('settings-tab-team'));
      customTeam.focus();
      return;
    }
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    stopMicMeter();
    if (adminDialog.open) closeAdmin();
    finishBinding();
    (returnFocus?.isConnected ? returnFocus : openButton).focus({ preventScroll: true });
  });
  window.cinemaSettings = {
    get: () => state,
    teams:Object.freeze(teams),
    setAdmission(teamName, color) {
      const name = normalizeTeam(teamName);
      if (!name || !validTeam(name) || !/^#[0-9a-f]{6}$/i.test(color)) return false;
      update({team:name, choseTeam:true, avatarColor:color.toLowerCase()});
      clearTeamError();
      refreshProfileControls();
      return true;
    },
    key: action => state.keys[action],
    peerVolume,
    setPeers,
    isOpen: () => dialog.open,
    open: () => open(),
    subscribe(callback) {
      subscribers.add(callback);
      callback(state);
      return () => subscribers.delete(callback);
    }
  };
})();
