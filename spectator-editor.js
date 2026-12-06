'use strict';
(() => {
  const stage = document.querySelector('#stage');
  const dialog = document.querySelector('#spectator-prop-dialog');
  const form = document.querySelector('#spectator-prop-form');
  const team = document.querySelector('#spectator-team');
  const canvas = document.querySelector('#spectator-art-canvas');
  const surface = canvas.getContext('2d', {alpha: false});
  const cursor = document.querySelector('#spectator-art-cursor');
  const color = document.querySelector('#spectator-art-color');
  const width = document.querySelector('#spectator-art-width');
  const file = document.querySelector('#spectator-art-file');
  const status = document.querySelector('#spectator-prop-status');
  const submit = form.querySelector('[type=submit]');
  const limit = 24000;
  const paper = '#fff7e8';
  const storageKey = 'cinema-prop-design';
  const teams = window.cinemaSettings.teams;
  const keys = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
  let design = {
    team: teams.includes(saved.team) ? saved.team : '',
    art: typeof saved.art === 'string' && saved.art.length <= limit &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(saved.art) ? saved.art : ''
  };
  let mode = '';
  let priorFocus;
  let inFullscreen = false;
  let stroke = null;
  let keyboard = null;
  let dirty = false;
  let hasArtwork = false;
  let loading = false;
  let revision = 0;

  for (const name of ['', ...teams]) team.add(new Option(name || '通用应援', name));

  function clear() {
    surface.fillStyle = paper;
    surface.fillRect(0, 0, canvas.width, canvas.height);
  }

  function drawImage(image) {
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const w = image.width * scale;
    const h = image.height * scale;
    clear();
    surface.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  }

  function line(from, to) {
    surface.strokeStyle = color.value;
    surface.fillStyle = color.value;
    surface.lineCap = 'round';
    surface.lineWidth = Number(width.value);
    surface.beginPath();
    if (from) {
      surface.moveTo(from.x, from.y);
      surface.lineTo(to.x, to.y);
      surface.stroke();
    } else {
      surface.arc(to.x, to.y, surface.lineWidth / 2, 0, Math.PI * 2);
      surface.fill();
    }
    dirty = true;
    hasArtwork = true;
  }

  function setLoading(value) {
    loading = value;
    submit.disabled = value;
  }

  function emitOpen(open) {
    window.dispatchEvent(new CustomEvent('cinemapropeditoropen', {detail: {open}}));
  }

  function finishClose() {
    if (!mode || dialog.open) return;
    mode = '';
    inFullscreen = false;
    revision++;
    stroke = keyboard = null;
    setLoading(false);
    if (priorFocus?.isConnected) priorFocus.focus({preventScroll: true});
    priorFocus = null;
    emitOpen(false);
  }

  function close() {
    if (!dialog.open) return;
    dialog.close();
    finishClose();
  }

  function open(item) {
    if (dialog.open || !['artboard', 'lightboard'].includes(item)) return false;
    mode = item;
    priorFocus = document.activeElement;
    inFullscreen = document.fullscreenElement === stage;
    document.querySelector('#spectator-prop-title').textContent = mode === 'artboard' ? '编辑手绘应援板' : '选择灯牌战队';
    document.querySelector('#spectator-team-field').hidden = mode !== 'lightboard';
    document.querySelector('#spectator-art-field').hidden = mode !== 'artboard';
    team.value = design.team || '';
    status.textContent = '';
    file.value = '';
    cursor.hidden = true;
    clear();
    dialog.showModal();
    if (mode === 'artboard') {
      dirty = false;
      hasArtwork = Boolean(design.art);
      if (design.art) {
        const current = ++revision;
        const image = new Image();
        image.src = design.art;
        setLoading(true);
        image.decode().then(() => {
          if (current === revision) drawImage(image);
        }, () => {
          if (current === revision) status.textContent = '上次保存的图片无法读取。';
        }).finally(() => {
          if (current === revision) setLoading(false);
        });
      }
      canvas.focus({preventScroll: true});
    } else {
      team.focus({preventScroll: true});
    }
    emitOpen(true);
    return true;
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * canvas.width / rect.width,
      y: (event.clientY - rect.top) * canvas.height / rect.height
    };
  }

  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || loading) return;
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({preventScroll: true});
    cursor.hidden = true;
    keyboard = null;
    stroke = {id: event.pointerId, last: point(event)};
    line(null, stroke.last);
  });
  canvas.addEventListener('pointermove', event => {
    if (stroke?.id !== event.pointerId) return;
    const next = point(event);
    line(stroke.last, next);
    stroke.last = next;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, event => {
      if (stroke?.id === event.pointerId) stroke = null;
    });
  }
  canvas.addEventListener('blur', () => { keyboard = null; cursor.hidden = true; });
  canvas.addEventListener('keydown', event => {
    const direction = keys[event.code];
    if ((!direction && event.code !== 'Space') || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (loading || stroke) return;
    keyboard ??= {x: canvas.width / 2, y: canvas.height / 2, down: false};
    if (direction) {
      const step = event.shiftKey ? 1 : 8;
      const [dx, dy] = direction;
      const next = {
        x: Math.max(0, Math.min(canvas.width - 1, keyboard.x + dx * step)),
        y: Math.max(0, Math.min(canvas.height - 1, keyboard.y + dy * step))
      };
      if (keyboard.down) line(keyboard, next);
      Object.assign(keyboard, next);
    } else if (!event.repeat) {
      keyboard.down = !keyboard.down;
      if (keyboard.down) line(null, keyboard);
      status.textContent = keyboard.down ? '已落笔。' : '已抬笔。';
    }
    cursor.hidden = false;
    cursor.style.left = keyboard.x / canvas.width * 100 + '%';
    cursor.style.top = keyboard.y / canvas.height * 100 + '%';
  });

  document.querySelector('#spectator-art-clear').addEventListener('click', () => {
    revision++;
    setLoading(false);
    clear();
    dirty = true;
    hasArtwork = false;
    file.value = '';
    status.textContent = '画板已清空。';
  });
  file.addEventListener('change', async () => {
    const source = file.files[0];
    file.value = '';
    if (!source) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(source.type) || source.size > 12 * 1024 * 1024) {
      status.textContent = '请选择不超过 12 MB 的 PNG、JPEG 或 WebP 图片。';
      return;
    }
    const current = ++revision;
    setLoading(true);
    status.textContent = '正在读取图片。';
    const url = URL.createObjectURL(source);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      if (current !== revision) return;
      if (image.naturalWidth > 8192 || image.naturalHeight > 8192) throw new Error('图片尺寸超过限制');
      drawImage(image);
      dirty = true;
      hasArtwork = true;
      status.textContent = '已导入图片。';
    } catch {
      if (current === revision) status.textContent = '读取失败，请选择边长不超过 8192 像素的有效图片。';
    } finally {
      URL.revokeObjectURL(url);
      if (current === revision) setLoading(false);
    }
  });

  function encode() {
    const output = document.createElement('canvas');
    const context = output.getContext('2d', {alpha: false});
    for (const scale of [1, .8, .65, .5, .35, .25, .125]) {
      output.width = Math.round(canvas.width * scale);
      output.height = Math.round(canvas.height * scale);
      context.drawImage(canvas, 0, 0, output.width, output.height);
      for (const quality of [.85, .65, .47, .3]) {
        const data = output.toDataURL('image/jpeg', quality);
        if (data.startsWith('data:image/jpeg;base64,') && data.length <= limit) return data;
      }
    }
    return '';
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (loading) return;
    if (mode === 'artboard' && dirty) {
      let art = '';
      try { if (hasArtwork) art = encode(); } catch {}
      if (hasArtwork && !art) {
        status.textContent = '画板压缩失败，请重试。';
        return;
      }
      design = {...design, art};
    } else if (mode === 'lightboard') {
      design = {...design, team: team.value};
    }
    try { localStorage.setItem(storageKey, JSON.stringify(design)); } catch {}
    window.dispatchEvent(new CustomEvent('cinemapropdesignchange', {detail: {...design}}));
    close();
  });
  document.querySelector('#spectator-prop-close').addEventListener('click', close);
  dialog.addEventListener('close', finishClose);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  document.addEventListener('fullscreenchange', () => {
    if (inFullscreen && document.fullscreenElement !== stage) close();
  });

  window.cinemaPropEditor = {open, close, isOpen: () => dialog.open, getDesign: () => ({...design})};
})();
