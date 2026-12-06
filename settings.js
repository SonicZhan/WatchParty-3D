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
    const previous = saved?.version === 3 ? null : saved?.version === 2 ? previousKeys : legacyKeys;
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
    return {
      version: 3,
      showFps: saved?.showFps === true,
      noiseSuppression: saved?.noiseSuppression !== false,
      vsync: saved?.vsync !== false,
      frameLimit: frameLimits.includes(saved?.frameLimit) ? saved.frameLimit : 144,
      keys: Object.freeze(keys),
      visuals: Object.freeze(visuals),
      matchVolume: cap(saved?.matchVolume, 0, 100, 65),
      mouseSensitivity: cap(saved?.mouseSensitivity, .25, 2.5, 1),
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
  const sensitivity = $('settings-sensitivity');
  const team = $('settings-team');
  const customTeam = $('settings-custom-team');
  const teamError = $('settings-team-error');
  const tabs = [...dialog.querySelectorAll('[role=tab]')];
  const keyButtons = new Map();
  const showFps = $('settings-show-fps');
  const noiseSuppression = $('settings-noise-suppression');
  noiseSuppression.value = state.noiseSuppression ? 'on' : 'off';
  noiseSuppression.addEventListener('change', () => update({noiseSuppression:noiseSuppression.value === 'on'}));
  showFps.checked = state.showFps;
  showFps.addEventListener('change', () => update({showFps:showFps.checked}));
  const vsync = $('settings-vsync');
  vsync.checked = state.vsync;
  vsync.addEventListener('change', () => update({vsync:vsync.checked}));
  const frameLimit = $('settings-frame-limit');
  for (const fps of frameLimits) frameLimit.add(new Option(fps ? fps + ' FPS' : '不限帧', String(fps)));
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
    sensitivity.value = state.mouseSensitivity;
    $('settings-sensitivity-value').textContent = state.mouseSensitivity.toFixed(2) + '×';
    fillRange(matchVolume);
    fillRange(sensitivity);
  }
  matchVolume.addEventListener('input', () => {
    update({ matchVolume: +matchVolume.value });
    updateVolumes();
  });
  sensitivity.addEventListener('input', () => {
    update({ mouseSensitivity: +sensitivity.value });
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
  const adminPassword = $('room-admin-password');
  const adminChannel = $('room-admin-channel');
  const adminStatus = $('room-admin-status');
  const roomChannels = ['zh','en','huya','bili1883358196'];
  let adminQueue = Promise.resolve();
  let adminVisit = 0, adminOpen = false, adminBusy = false, adminUnlocked = false, channelRevision = 0;
  let confirmedChannel = 'zh';

  function renderAdmin() {
    adminUnlock.hidden = adminUnlocked;
    adminChannelForm.hidden = !adminUnlocked;
    $('room-admin-verify').disabled = adminBusy;
    $('room-admin-apply').disabled = adminBusy;
    const lockBtn = $('room-admin-lock');
    if (lockBtn) lockBtn.disabled = adminBusy;
    adminChannel.disabled = adminBusy;
  }
  function postAdmin(action, data) {
    return fetch(`/api/admin/${action}`, {method:'POST', credentials:'include',
      headers:{'content-type':'application/json'}, body:JSON.stringify(data), signal:AbortSignal.timeout(8000)});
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
        if (roomChannels.includes(result.channel) && revision === channelRevision) {
          confirmedChannel = result.channel;
          adminChannel.value = confirmedChannel;
        }
        adminUnlocked = Boolean(result.unlocked);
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
    adminStatus.textContent = action === 'unlock' ? '正在验证…' : action === 'lock' ? '正在退出管理员…' : '正在切换…';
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
          adminStatus.textContent = action === 'channel' ? '管理员验证已失效，请重新验证。' :
            response.status === 401 ? '管理员密码不正确，请重试。' : '当前房间无法验证管理员身份。';
          return;
        }
        if (!response.ok) throw Error('Admin request failed');
        const result = await response.json();
        if (!current()) return;
        const hasChannel = roomChannels.includes(result.channel);
        if (!result.ok || (action === 'channel' && !hasChannel)) throw Error('Invalid admin response');
        if (hasChannel && revision === channelRevision) confirmedChannel = result.channel;
        adminChannel.value = confirmedChannel;
        if (action === 'unlock') {
          adminUnlocked = true;
          adminStatus.textContent = '已解锁（本机当前账号后续免密）';
        } else if (action === 'lock') {
          adminUnlocked = false;
          adminStatus.textContent = '已取消本机管理员免密。';
        } else adminStatus.textContent = '已切换全房直播频道。';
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
    adminStatus.textContent = '';
    adminBusy = false;
    renderAdmin();
  }
  $('room-admin-lock')?.addEventListener('click', () => {
    if (adminUnlocked && !adminBusy) void administer('lock', {});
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
    if (adminUnlocked && roomChannels.includes(adminChannel.value)) {
      void administer('channel',{channel:adminChannel.value});
    }
  });
  window.addEventListener('cinema-room-channel', event => {
    if (!roomChannels.includes(event.detail?.channel)) return;
    channelRevision++;
    confirmedChannel = event.detail.channel;
    adminChannel.value = confirmedChannel;
  });

  function open(focusAfterClose = document.activeElement) {
    if (dialog.open) return;
    returnFocus = focusAfterClose;
    if (document.pointerLockElement) document.exitPointerLock();
    dialog.showModal();
    document.dispatchEvent(new Event('cinema-settings-open', { bubbles: true }));
    tabs.find(tab => tab.getAttribute('aria-selected') === 'true').focus();
  }
  openButton.addEventListener('click', event => open(event.detail > 0 ? $('game') : openButton));
  $('hud-settings').addEventListener('click', () => open($('game')));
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
