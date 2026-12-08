'use strict';
(() => {
  const HOTBAR_SIZE = 9;
  const STORAGE_SIZE = 27;
  const BAG_SIZE = HOTBAR_SIZE + STORAGE_SIZE;
  const {items, slots: equipment} = window.cinemaGear;
  const equipmentSlots = Object.keys(equipment);
  const starterItems = Object.keys(items);
  const props = {
    lightboard: {name: '战队灯牌', mark: '灯牌', edit: '选择战队'},
    artboard: {name: '手绘应援板', mark: '画板', edit: '编辑画板'},
    flashlight: {name: '手电筒', mark: '手电'},
    binoculars: {name: '望远镜', mark: '望远镜'}
  };
  const hud = document.querySelector('#inventory-hud');
  const stage = document.querySelector('#stage');
  const canvas = document.querySelector('#game');
  const openButton = document.querySelector('#open-inventory');
  const dialog = document.querySelector('#inventory-dialog');
  const closeButton = document.querySelector('#inventory-close');
  const message = document.querySelector('#inventory-message');
  const ticketText = document.querySelector('#inventory-ticket-text');
  const fieldList = document.querySelector('#inventory-ticket-fields');
  const emptyMessage = document.querySelector('#inventory-ticket-empty');
  const title = document.querySelector('#inventory-ticket-title');
  const preview = document.querySelector('#inventory-ticket-preview');
  const view = document.querySelector('#inventory-ticket-view');
  const gearAction = document.querySelector('#inventory-gear-action');
  const propAction = document.querySelector('#inventory-prop-action');
  const dragGhost = document.createElement('span');
  dragGhost.className = 'inventory-drag-ghost';
  dragGhost.hidden = true;
  dragGhost.setAttribute('aria-hidden', 'true');
  dialog.append(dragGhost);
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  const editable = 'input, select, textarea, [contenteditable=true]';
  let enabled = true;
  let selected = 0;
  let inspectedSlot = 0;
  let ticket = null;
  let ticketSlot = HOTBAR_SIZE - 1;
  let picked = null;
  let pointerDrag = null;
  let suppressPointerClick = false;
  let inspector = null;
  let inspectorFrame = 0;
  let orbit = null;
  let shownItem = null;
  let profileKey = 'cinema-inventory:local';
  const layouts = new Map();
  let inventory = {};
  let yaw = 0;
  let pitch = 0;
  let hovered = null;
  let focusBeforeOpen = null;
  let opened = false;
  let openedFullscreen = false;
  let wheelAccum = 0;
  let lastWheelTime = -Infinity;
  const modelIcons = new Map();
  let lastIconTeam = window.cinemaSettings?.get?.().team || 'none';

  const kindOf = slot => equipmentSlots[slot - BAG_SIZE];
  const itemAt = slot => ticket && slot === ticketSlot ? 'ticket' : inventory[slot];
  const labelOf = item => item === 'ticket' ? '入场门票' : (items[item] || props[item])?.name;
  const markOf = item => item === 'ticket' ? (ticket.seat || 'NFT1') : (items[item] || props[item])?.mark;
  const accepts = (slot, item) => !kindOf(slot) || !item || items[item]?.slot === kindOf(slot);
  const gear = () => Object.fromEntries(equipmentSlots.map((kind, i) => [kind, inventory[BAG_SIZE + i] || null]));

  function save() {
    const layout = { items: { ...inventory }, ticketSlot, version: 2 };
    layouts.set(profileKey, layout);
    try { localStorage.setItem(profileKey, JSON.stringify(layout)); } catch {}
  }

  function restore(key, remote) {
    profileKey = key;
    let layout = layouts.get(key);
    if (!layout) {
      try { layout = JSON.parse(localStorage.getItem(key)); } catch {}
    }
    inventory = {};
    ticketSlot = Number.isInteger(layout?.ticketSlot) && layout.ticketSlot >= 0 && layout.ticketSlot < BAG_SIZE
      ? layout.ticketSlot : HOTBAR_SIZE - 1;
    const missing = new Set([...starterItems, ...Object.keys(props)]);
    for (let slot = 0; slot < BAG_SIZE + equipmentSlots.length; slot++) {
      const id = layout ? layout.items?.[slot] : remote?.[kindOf(slot)];
      if (slot !== ticketSlot && missing.has(id) && accepts(slot, id)) {
        inventory[slot] = id;
        missing.delete(id);
      }
    }
    const placeProp = (id, slot) => {
      if (!missing.has(id) || slot === undefined || slot === ticketSlot || inventory[slot]) return;
      inventory[slot] = id;
      missing.delete(id);
    };
    if (!layout || layout.version !== 2) {
      for (const slot of [0, HOTBAR_SIZE - 1, 1, 2]) {
        const id = inventory[slot];
        if (!id || (slot === 1 || slot === 2) && !props[id]) continue;
        const freeSlot = Array.from({length: STORAGE_SIZE}, (_, i) => HOTBAR_SIZE + i)
          .find(index => index !== ticketSlot && !inventory[index]);
        if (freeSlot !== undefined) { inventory[freeSlot] = id; delete inventory[slot]; }
      }
      ticketSlot = HOTBAR_SIZE - 1;
    }
    let free = HOTBAR_SIZE;
    for (const id of missing) {
      while (free === ticketSlot || inventory[free]) free++;
      inventory[free] = id;
    }
    save();
  }

  function emitGear() {
    window.dispatchEvent(new CustomEvent('cinemagearchange', {detail:gear()}));
  }

  const held = () => enabled && Boolean(ticket) && ticketSlot === selected;
  const heldItem = () => {
    const item = itemAt(selected);
    return enabled && (item === 'ticket' || props[item]) ? item : '';
  };
  const edit = item => Boolean(props[item]?.edit && window.cinemaPropEditor?.open(item));
  function emitChange() {
    window.dispatchEvent(new CustomEvent('ticketinventorychange', {
      detail: { held: held(), item: heldItem(), selected: selected + 1, ticket, open: dialog.open }
    }));
  }

  function emitOpen(open) {
    window.dispatchEvent(new CustomEvent('ticketinventoryopen', { detail: { open } }));
    emitChange();
  }

  function renderSlots() {
    for (const { slots, interactive } of groups) {
      for (const { slot, button, stamp } of slots) {
        const item = itemAt(slot);
        const kind = kindOf(slot);
        const active = slot === selected;
        button.classList.toggle('item-slot-selected', active);
        button.classList.toggle('item-slot-picked', interactive && picked === slot);
        button.classList.toggle('item-slot-inspected', interactive && inspectedSlot === slot);
        if (interactive) button.setAttribute('aria-pressed', String(inspectedSlot === slot));
        else button.setAttribute('aria-pressed', String(active));
        if (interactive) {
          const first = kind ? BAG_SIZE : slot < HOTBAR_SIZE ? selected : HOTBAR_SIZE;
          if (!slots.some(entry => entry.button === document.activeElement)) button.tabIndex = slot === first ? 0 : -1;
        } else {
          button.tabIndex = active ? 0 : -1;
        }
        const hasItem = Boolean(item);
        const iconUrl = hasItem && modelIcons.has(item) ? 'url("' + modelIcons.get(item) + '")' : '';
        stamp.textContent = hasItem ? '' : kind ? equipment[kind] : '';
        stamp.dataset.item = item || '';
        stamp.dataset.modelIcon = String(hasItem);
        if (stamp._iconUrl !== iconUrl) {
          stamp._iconUrl = iconUrl;
          stamp.style.backgroundImage = iconUrl;
        }
        stamp.hidden = !item && !kind;
        button.dataset.occupied = String(Boolean(item));
        const position = kind ? equipment[kind] + '装备格' : slot < HOTBAR_SIZE
          ? '快捷栏 ' + (slot + 1) : '背包格 ' + (slot - HOTBAR_SIZE + 1);
        button.setAttribute('aria-label', position + '，' + (labelOf(item) || '空'));
        button.title = kind ? position + (item ? ' · ' + labelOf(item) : '') : labelOf(item) || '';
      }
    }
  }

  function renderTicket() {
    const id = itemAt(inspectedSlot);
    const item = id === 'ticket' ? ticket : id;
    title.textContent = labelOf(id) || '物品检查';
    emptyMessage.hidden = Boolean(item);
    ticketText.hidden = id !== 'ticket';
    if (ticketText.hidden) ticketText.open = false;
    gearAction.hidden = !items[id];
    propAction.hidden = !props[id]?.edit;
    propAction.textContent = props[id]?.edit || '';
    gearAction.textContent = kindOf(inspectedSlot) ? '卸下' : '穿戴';
    preview.hidden = !item || !dialog.open;
    view.setAttribute('aria-label', title.textContent + '三维预览');
    if (item !== shownItem) {
      shownItem = item;
      yaw = pitch = 0;
      if (inspector) updateInspector(inspector);
    }
    scheduleInspector();
    fieldList.replaceChildren();
    if (id !== 'ticket') return;
    const issueTime = new Date(ticket.issuedAt);
    const issued = ticket.issuedAt && Number.isFinite(issueTime.getTime()) ? dateFormat.format(issueTime) : '';
    const fields = [
      ['席位', ticket.seat], ['场次', [ticket.showNumber, ticket.showName].filter(Boolean).join(' · ')],
      ['日期', ticket.date], ['昵称', ticket.username], ['支持战队', ticket.team === 'none' ? '未选择' : ticket.team],
      ['房间', ticket.roomId], ['出票时间', issued], ['票号', ticket.id]
    ];
    for (const [label, value] of fields) {
      if (value === undefined || value === null || value === '') continue;
      const row = document.createElement('div');
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      row.append(term, description);
      fieldList.append(row);
    }
  }

  function createInspector() {
    const THREE = window.THREE;
    const prop = window.createTicketProp?.();
    if (!THREE || !prop) return null;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: view, alpha: true, antialias: true });
    } catch {
      prop.release();
      return null;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    const pivot = new THREE.Group();
    scene.add(pivot);
    const ticketView = prop.cloneView();
    pivot.add(ticketView);
    const light = new THREE.DirectionalLight(0xffeed7, 3);
    light.position.set(1, 2, 3);
    scene.add(new THREE.HemisphereLight(0xfff5e5, 0x998475, 2), light);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 2);
    const state = { renderer, scene, camera, pivot, prop, ticketView, gearView: null, width: 0, height: 0, ratio: 0 };
    updateInspector(state);
    return state;
  }

  function updateInspector(state) {
    const THREE = window.THREE;
    state.gearView?.root.removeFromParent();
    state.gearView?.dispose();
    state.gearView = null;
    state.ticketView.visible = shownItem && typeof shownItem === 'object';
    if (state.ticketView.visible) {
      state.prop.print(shownItem);
      state.prop.ready?.then(scheduleInspector);
    } else if (props[shownItem]) {
      const prop = window.spectatorProps?.create(shownItem, window.cinemaPropEditor.getDesign(), scheduleInspector);
      if (!prop) return;
      state.gearView = prop;
      const bounds = new THREE.Box3().setFromObject(prop.root);
      const scale = .22 / bounds.getSize(new THREE.Vector3()).length();
      prop.root.position.sub(bounds.getCenter(new THREE.Vector3()).multiplyScalar(scale));
      prop.root.scale.multiplyScalar(scale);
      state.pivot.add(prop.root);
    } else if (shownItem) {
      const cosmetic = window.cinemaGear.create(shownItem, {
        team: window.cinemaSettings?.get?.().team || 'none',
        onUpdate: scheduleInspector
      });
      state.gearView = cosmetic;
      state.pivot.add(cosmetic.root);
      cosmetic.ready.then(() => {
        if (state.gearView !== cosmetic) return;
        const bounds = new THREE.Box3().setFromObject(cosmetic.root);
        if (bounds.isEmpty()) return;
        const size = bounds.getSize(new THREE.Vector3()).length();
        const scale = .22 / size;
        cosmetic.root.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-scale);
        cosmetic.root.scale.setScalar(scale);
        scheduleInspector();
      });
    }
  }

  function scheduleInspector() {
    if (inspectorFrame || !dialog.open || preview.hidden) return;
    inspectorFrame = requestAnimationFrame(() => {
      inspectorFrame = 0;
      if (!dialog.open || preview.hidden) return;
      inspector ??= createInspector();
      if (!inspector) {
        preview.hidden = true;
        return;
      }
      const { renderer, scene, camera, pivot } = inspector;
      const width = preview.clientWidth;
      const height = view.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (!width || !height) return;
      if (width !== inspector.width || height !== inspector.height || ratio !== inspector.ratio) {
        Object.assign(inspector, { width, height, ratio });
        renderer.setPixelRatio(ratio);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        const fov = Math.tan(camera.fov * Math.PI / 360);
        camera.position.z = Math.max(0.048 / fov, 0.108 / (fov * camera.aspect)) * 1.12;
        camera.updateProjectionMatrix();
      }
      pivot.rotation.set(pitch, yaw, 0, 'YXZ');
      renderer.render(scene, camera);
    });
  }

  function rotateInspector(deltaYaw, deltaPitch) {
    yaw = (yaw + deltaYaw) % (Math.PI * 2);
    pitch = Math.max(-1.35, Math.min(1.35, pitch + deltaPitch));
    scheduleInspector();
  }

  function inspect(slot) {
    inspectedSlot = slot;
    if (slot < HOTBAR_SIZE) select(slot);
    renderSlots();
    renderTicket();
  }

  function select(slot) {
    if (slot === selected) return;
    const prev = selected;
    selected = slot;
    // Ultra-fast O(1) hotbar highlight update so 1000Hz mouse wheel spins never stall the main thread.
    for (const idx of [0, 1]) {
      const group = groups[idx];
      if (!group) continue;
      for (const s of [prev, selected]) {
        const entry = group.slots[s];
        if (!entry) continue;
        const active = s === selected;
        entry.button.classList.toggle('item-slot-selected', active);
        if (!group.interactive) {
          entry.button.setAttribute('aria-pressed', String(active));
          entry.button.tabIndex = active ? 0 : -1;
        }
      }
    }
    emitChange();
  }

  function swap(first, second) {
    picked = null;
    const from = itemAt(first);
    const to = itemAt(second);
    if (first === second || (!from && !to)) {
      message.textContent = '';
    } else if (!accepts(first, to) || !accepts(second, from)) {
      message.textContent = '这个装备格只接受对应的配饰。';
    } else {
      const before = gear();
      for (const [slot, item] of [[first, to], [second, from]]) {
        delete inventory[slot];
        if (item === 'ticket') ticketSlot = slot;
        else if (item) inventory[slot] = item;
      }
      save();
      inspectedSlot = from ? second : first;
      const changed = gear();
      message.textContent = kindOf(inspectedSlot)
        ? '已穿戴' + labelOf(itemAt(inspectedSlot)) : '已移放' + labelOf(itemAt(inspectedSlot));
      if (equipmentSlots.some(slot => before[slot] !== changed[slot])) emitGear();
      renderTicket();
      emitChange();
    }
    renderSlots();
  }

  function quickEquip(slot) {
    const item = items[itemAt(slot)];
    if (!item || pointerDrag) return;
    if (!kindOf(slot)) {
      swap(slot, BAG_SIZE + equipmentSlots.indexOf(item.slot));
      return;
    }
    const free = Array.from({length:STORAGE_SIZE}, (_, i) => HOTBAR_SIZE + i)
      .concat(Array.from({length:HOTBAR_SIZE}, (_, i) => i)).find(index => index !== ticketSlot && !itemAt(index));
    if (free === undefined) message.textContent = '背包已满。';
    else swap(slot, free);
  }

  function clearPointerDrag() {
    if (!pointerDrag) return;
    const { button, id, target } = pointerDrag;
    pointerDrag = null;
    target?.classList.remove('item-slot-drop-target');
    button.classList.remove('item-slot-dragging');
    dragGhost.hidden = true;
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
  }

  function dropTarget(event) {
    return document.elementFromPoint(event.clientX, event.clientY)
      ?.closest('#inventory-storage .item-slot, #inventory-hotbar .item-slot, #inventory-gear .item-slot') ?? null;
  }
  // Keep browser-native image dragging from stealing the slot's pointer drag.
  dialog.addEventListener('dragstart', event => {
    if (event.target.closest?.('.item-slot')) event.preventDefault();
  });

  function handleDragStart(event) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressPointerClick = false;
    const button = event.currentTarget;
    const from = Number(button.dataset.slot);
    const item = itemAt(from);
    if (!item || pointerDrag) return;
    pointerDrag = {
      button, id: event.pointerId, from, item, x: event.clientX, y: event.clientY,
      started: false, target: null
    };
    button.setPointerCapture(event.pointerId);
  }

  function handleDragMove(event) {
    if (pointerDrag?.id !== event.pointerId) return;
    const drag = pointerDrag;
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.started = true;
      suppressPointerClick = true;
      picked = null;
      renderSlots();
      drag.button.classList.add('item-slot-dragging');
      if (modelIcons.has(drag.item)) {
        dragGhost.textContent = '';
        dragGhost.dataset.modelIcon = 'true';
        dragGhost.style.backgroundImage = 'url("' + modelIcons.get(drag.item) + '")';
      } else {
        dragGhost.dataset.modelIcon = 'false';
        dragGhost.style.backgroundImage = '';
        dragGhost.textContent = markOf(drag.item);
      }
      dragGhost.hidden = false;
    }
    const target = dropTarget(event);
    const valid = target && accepts(Number(target.dataset.slot), drag.item)
      && accepts(drag.from, itemAt(Number(target.dataset.slot))) ? target : null;
    if (valid !== drag.target) {
      drag.target?.classList.remove('item-slot-drop-target');
      drag.target = valid;
      valid?.classList.add('item-slot-drop-target');
    }
    dragGhost.style.left = event.clientX + 'px';
    dragGhost.style.top = event.clientY + 'px';
  }

  function handleDragEnd(event) {
    if (pointerDrag?.id !== event.pointerId) return;
    const { from, started } = pointerDrag;
    const target = started && event.type === 'pointerup' ? dropTarget(event) : null;
    clearPointerDrag();
    if (target) {
      const slot = Number(target.dataset.slot);
      swap(from, slot);
      target.focus({ preventScroll: true });
    }
  }

  const groups = [
    ['ticket-hotbar', 0, HOTBAR_SIZE, false],
    ['inventory-hotbar', 0, HOTBAR_SIZE, true],
    ['inventory-storage', HOTBAR_SIZE, STORAGE_SIZE, true],
    ['inventory-gear', BAG_SIZE, equipmentSlots.length, true]
  ].map(([id, start, size, interactive]) => {
    const container = document.getElementById(id);
    const slots = [];
    for (let slot = start; slot < start + size; slot++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'item-slot';
      button.dataset.slot = String(slot);
      button.draggable = false;
      const stamp = document.createElement('span');
      stamp.className = 'item-ticket-stamp';
      stamp.setAttribute('aria-hidden', 'true');
      if (slot < HOTBAR_SIZE) {
        const number = document.createElement('span');
        number.className = 'item-slot-number';
        number.textContent = slot + 1;
        number.setAttribute('aria-hidden', 'true');
        button.append(number);
      }
      button.append(stamp);
      button.addEventListener('click', event => {
        if (interactive) {
          if (event.detail > 0 && suppressPointerClick) {
            suppressPointerClick = false;
            return;
          }
          inspect(slot);
        } else {
          select(slot);
          if (event.detail > 0) canvas.focus({ preventScroll: true });
        }
      });
      if (interactive) {
        button.addEventListener('contextmenu', event => {
          if (props[itemAt(slot)]?.edit) {
            event.preventDefault();
            inspect(slot);
            edit(itemAt(slot));
            return;
          }
          if (!items[itemAt(slot)]) return;
          event.preventDefault();
          quickEquip(slot);
        });
        button.addEventListener('pointerdown', handleDragStart);
        button.addEventListener('pointermove', handleDragMove);
        button.addEventListener('pointerup', handleDragEnd);
        button.addEventListener('pointercancel', handleDragEnd);
        button.addEventListener('lostpointercapture', handleDragEnd);
      }
      if (interactive && slot >= HOTBAR_SIZE && slot < BAG_SIZE) {
        button.addEventListener('pointerenter', () => { hovered = slot; });
        button.addEventListener('pointerleave', () => { if (hovered === slot) hovered = null; });
        button.dataset.storageSlot = String(slot);
      }
      if (interactive) button.addEventListener('focus', () => {
        for (const entry of slots) entry.button.tabIndex = entry.button === button ? 0 : -1;
      });
      container.append(button);
      slots.push({ slot, button, stamp });
    }
    return { slots, interactive };
  });

  const ICON_ANGLES = {
    'top-hat':     { rx: 0.30, ry: -0.46, rz: 0.06, zoom: 2.30 },
    'red-hat':     { rx: 0.30, ry: -0.46, rz: 0.06, zoom: 2.30 },
    sunglasses:    { rx: 0.18, ry: -0.48, rz: -0.06, zoom: 2.25 },
    'team-jersey': { rx: 0.12, ry: -0.26, rz: 0.00, zoom: 2.25 },
    lightboard:    { rx: 0.10, ry: -0.24, rz: -0.04, zoom: 2.10 },
    artboard:      { rx: 0.10, ry: -0.24, rz: -0.04, zoom: 2.10 },
    flashlight:    { rx: 0.36, ry: -0.72, rz: -0.26, zoom: 2.05 },
    binoculars:    { rx: 0.30, ry: -0.58, rz: 0.04, zoom: 2.20 },
    ticket:        { rx: 0.10, ry: -0.20, rz: -0.14, zoom: 2.00 }
  };

  let iconQueue = Promise.resolve();
  let iconRendererState = null;
  function getIconRendererState() {
    if (iconRendererState) return iconRendererState;
    if (!window.THREE) return null;
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }); }
    catch { return null; }
    renderer.setSize(128, 128, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      iconRendererState = null;
    }, { once: true });
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xfff8ee, 0x64606b, 2.2));
    const key = new THREE.DirectionalLight(0xfff2dc, 3.0);
    key.position.set(2.2, 3.2, 4.0);
    const rim = new THREE.DirectionalLight(0xaad0ff, 1.3);
    rim.position.set(-2.5, 1.4, -2.5);
    scene.add(key, rim);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    iconRendererState = { renderer, scene, camera };
    return iconRendererState;
  }
  function refreshModelIcons(targetIds) {
    if (!window.THREE) return;
    const ids = targetIds || [...Object.keys(items), ...Object.keys(props), ...(ticket ? ['ticket'] : [])];
    iconQueue = iconQueue.then(async () => {
      const state = getIconRendererState();
      if (!state) return;
      const { renderer, scene, camera } = state;
      const team = window.cinemaSettings?.get?.().team || 'none';
      const design = window.cinemaPropEditor?.getDesign?.() || { team, art: '' };

      const snapshotObject = (id, rootObj) => {
        const wrapper = new THREE.Group();
        wrapper.add(rootObj);
        scene.add(wrapper);
        const bounds = new THREE.Box3().setFromObject(rootObj);
        if (!bounds.isEmpty()) {
          const center = bounds.getCenter(new THREE.Vector3());
          rootObj.position.sub(center);
          const pose = ICON_ANGLES[id] || { rx: 0.18, ry: -0.35, rz: 0, zoom: 2.35 };
          wrapper.rotation.set(pose.rx, pose.ry, pose.rz, 'YXZ');
          const rBounds = new THREE.Box3().setFromObject(wrapper);
          const rSize = rBounds.getSize(new THREE.Vector3());
          const maxDim = Math.max(rSize.x, rSize.y, rSize.z * 0.7);
          camera.position.set(0, 0, Math.max(0.05, maxDim * pose.zoom));
          camera.lookAt(0, 0, 0);
          renderer.render(scene, camera);
          modelIcons.set(id, renderer.domElement.toDataURL('image/png'));
        }
        scene.remove(wrapper);
      };

      for (const id of ids) {
        if (items[id]) {
          let resolveTex;
          const texDone = new Promise(r => { resolveTex = r; });
          const model = window.cinemaGear.create(id, { team, onUpdate: resolveTex });
          await model.ready;
          if (id === 'team-jersey') await Promise.race([texDone, new Promise(r => setTimeout(r, 120))]);
          snapshotObject(id, model.root);
          model.dispose();
        } else if (props[id] && window.spectatorProps) {
          let resolveTex;
          const texDone = new Promise(r => { resolveTex = r; });
          const prop = window.spectatorProps.create(id, design, resolveTex);
          if (id === 'lightboard' || id === 'artboard') {
            await Promise.race([texDone, new Promise(r => setTimeout(r, 180))]);
            await new Promise(r => setTimeout(r, 40));
          }
          snapshotObject(id, prop.root);
          prop.dispose();
        } else if (id === 'ticket' && ticket && window.createTicketProp) {
          const tp = window.createTicketProp();
          tp.print(ticket);
          await Promise.race([tp.ready || Promise.resolve(), new Promise(r => setTimeout(r, 180))]);
          const tv = tp.cloneView();
          snapshotObject('ticket', tv);
          tp.release();
        }
      }
      renderSlots();
    }).catch(() => {});
  }
  refreshModelIcons();

  window.addEventListener('pagehide', () => {
    if (iconRendererState) {
      try { iconRendererState.renderer.dispose(); iconRendererState.renderer.forceContextLoss?.(); } catch {}
      iconRendererState = null;
    }
    if (avatarPreview) {
      try { avatarPreview.model?.dispose?.(); avatarPreview.renderer.dispose(); avatarPreview.renderer.forceContextLoss?.(); } catch {}
      avatarPreview = null;
    }
  }, { once: true });

  let avatarPreview;
  async function renderAvatarPreview() {
    if (!dialog.open || !window.THREE || !window.createAvatar) return;
    const target = document.getElementById('inventory-avatar');
    if (!avatarPreview) {
      let renderer;
      try { renderer = new THREE.WebGLRenderer({canvas:target,alpha:true,antialias:true}); }
      catch { return; }
      renderer.setSize(260,448,false);
      renderer.outputColorSpace=THREE.SRGBColorSpace;
      const scene=new THREE.Scene(), model=window.createAvatar();
      scene.add(model.root, new THREE.HemisphereLight(0xffffff,0x7b7270,2));
      const light=new THREE.DirectionalLight(0xffffff,3);
      light.position.set(2,3,4); scene.add(light);
      const camera=new THREE.PerspectiveCamera(35,260/448,.01,100);
      avatarPreview={renderer,scene,model,camera};
      await model.ready;
      const bounds=new THREE.Box3().setFromObject(model.root);
      const center=bounds.getCenter(new THREE.Vector3()), size=bounds.getSize(new THREE.Vector3());
      camera.position.set(center.x,center.y,center.z+Math.max(size.y*1.9,size.x*2.8));
      camera.lookAt(center);
    }
    const {renderer,scene,model,camera}=avatarPreview;
    const cfg = window.cinemaSettings?.get();
    model.setColor(cfg?.avatarColor || '#15baa5');
    model.setTeam(cfg?.team || 'none');
    model.setGear(gear());
    renderer.render(scene,camera);
    setTimeout(() => { if (dialog.open) renderer.render(scene,camera); },300);
  }
  window.addEventListener('cinemagearchange', () => { void renderAvatarPreview(); });
  window.cinemaSettings?.subscribe(cfg => {
    const nextTeam = cfg?.team || 'none';
    if (nextTeam !== lastIconTeam) {
      lastIconTeam = nextTeam;
      if (shownItem === 'team-jersey') {
        inspector?.gearView?.setTeam?.(nextTeam);
        scheduleInspector();
      }
      refreshModelIcons(['team-jersey']);
    }
    if (dialog.open) void renderAvatarPreview();
  });

  function open() {
    if (!enabled || stage.classList.contains('focused') || document.querySelector('dialog[open]')) return;
    focusBeforeOpen = document.activeElement;
    openedFullscreen = document.fullscreenElement === stage;
    setTimeout(() => { void renderAvatarPreview(); },0);
    dialog.showModal();
    opened = true;
    inspect(selected);
    emitOpen(true);
    groups[1].slots[selected].button.focus();
  }

  function finishClose() {
    if (!opened || dialog.open) return;
    opened = false;
    openedFullscreen = false;
    clearPointerDrag();
    if (orbit && view.hasPointerCapture(orbit.id)) view.releasePointerCapture(orbit.id);
    orbit = null;
    if (inspectorFrame) cancelAnimationFrame(inspectorFrame);
    inspectorFrame = 0;
    preview.hidden = true;
    picked = hovered = null;
    message.textContent = '';
    renderSlots();
    const restore = focusBeforeOpen?.isConnected ? focusBeforeOpen : canvas;
    focusBeforeOpen = null;
    restore.focus({ preventScroll: true });
    emitOpen(false);
  }

  function close() {
    if (!dialog.open) return;
    dialog.close();
    // The game requests mouse lock in this gesture, before the browser queues the close event.
    finishClose();
  }

  openButton.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  gearAction.addEventListener('click', () => {
    quickEquip(inspectedSlot);
    if (!gearAction.hidden) gearAction.focus({preventScroll:true});
  });
  propAction.addEventListener('click', () => edit(itemAt(inspectedSlot)));
  window.addEventListener('cinemapropdesignchange', event => {
    refreshModelIcons(['lightboard', 'artboard']);
    if (!props[shownItem]) return;
    inspector?.gearView?.setDesign?.(event.detail);
    scheduleInspector();
  });
  dialog.addEventListener('close', finishClose);
  new ResizeObserver(scheduleInspector).observe(preview);
  window.addEventListener('resize', scheduleInspector);
  window.addEventListener('pagehide', event => {
    if (!inspector || event.persisted) return;
    inspector.gearView?.dispose();
    inspector.prop.release();
    inspector.renderer.dispose();
    inspector = null;
  });
  view.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || orbit) return;
    orbit = { id: event.pointerId, x: event.clientX, y: event.clientY };
    view.focus({ preventScroll: true });
    view.setPointerCapture(event.pointerId);
  });
  view.addEventListener('pointermove', event => {
    if (orbit?.id !== event.pointerId) return;
    rotateInspector((event.clientX - orbit.x) * 0.014, (event.clientY - orbit.y) * 0.014);
    orbit.x = event.clientX;
    orbit.y = event.clientY;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    view.addEventListener(type, event => {
      if (orbit?.id === event.pointerId) orbit = null;
    });
  }
  document.addEventListener('fullscreenchange', () => {
    if (openedFullscreen && document.fullscreenElement !== stage) close();
  });

  window.addEventListener('keydown', event => {
    if (!enabled || event.altKey || event.metaKey ||
        event.target.closest?.(editable) || stage.classList.contains('focused')) return;
    if (window.cinemaPropEditor?.isOpen()) return;
    const modal = document.querySelector('dialog[open]');
    if (modal && modal !== dialog) return;
    const hotbarDigit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code) || (!event.shiftKey && /^[1-9]$/.exec(event.key));
    if (hotbarDigit && !dialog.open) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) select(Number(hotbarDigit[1]) - 1);
      return;
    }
    if (event.ctrlKey || event.isComposing) return;
    if (event.code === 'Tab' && !event.shiftKey) {
      const fullscreen = document.fullscreenElement === stage;
      if (dialog.open && !fullscreen) return;
      const inGame = fullscreen || document.pointerLockElement === canvas || event.target === canvas;
      if (!dialog.open && !inGame) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (dialog.open) close();
      else open();
      return;
    }
    if (dialog.open && event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (picked !== null || pointerDrag) {
        clearPointerDrag();
        picked = null;
        message.textContent = '已取消移动。';
        renderSlots();
      } else close();
      return;
    }
    const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -HOTBAR_SIZE, ArrowDown: HOTBAR_SIZE }[event.code];
    const current = event.target.dataset?.slot;
    if (dialog.open && event.target === view && (direction || event.code === 'Home' || event.code === 'Enter')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === 'Home') {
        yaw = pitch = 0;
        scheduleInspector();
      } else if (event.code === 'Enter') {
        if (!event.repeat) rotateInspector(Math.PI, 0);
      } else if (Math.abs(direction) === 1) {
        rotateInspector(direction * 0.2, 0);
      } else {
        rotateInspector(0, Math.sign(direction) * 0.2);
      }
      return;
    }
    if (dialog.open && event.shiftKey && event.code === 'Space' && current !== undefined) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || pointerDrag) return;
      const slot = Number(current);
      if (picked !== null) {
        swap(picked, slot);
      } else if (itemAt(slot)) {
        picked = slot;
        message.textContent = '已拿起' + labelOf(itemAt(slot)) + '。用方向键选格，Shift + 空格放下。';
        renderSlots();
      }
      return;
    }
    if (direction && dialog.open && current !== undefined) {
      const from = Number(current);
      const visualIndex = from < HOTBAR_SIZE ? from + STORAGE_SIZE : from - HOTBAR_SIZE;
      const next = visualIndex + direction;
      let target = next >= STORAGE_SIZE ? next - STORAGE_SIZE : next + HOTBAR_SIZE;
      if (kindOf(from)) {
        target = event.code === 'ArrowDown' ? HOTBAR_SIZE + from - BAG_SIZE
          : Math.abs(direction) === 1 && kindOf(from + direction) ? from + direction : from;
      } else if (event.code === 'ArrowUp' && next < 0) {
        target = BAG_SIZE + Math.min(visualIndex, equipmentSlots.length - 1);
      } else if (next < 0 || next >= BAG_SIZE) target = from;
      event.preventDefault();
      event.stopImmediatePropagation();
      const group = kindOf(target) ? groups[3] : target < HOTBAR_SIZE ? groups[1] : groups[2];
      group.slots.find(entry => entry.slot === target)?.button.focus();
      return;
    }
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
    if (!digit || event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const slot = Number(digit[1]) - 1;
    const focusedSlot = document.activeElement?.dataset.storageSlot;
    if (dialog.open) {
      if (pointerDrag) return;
      if (hovered !== null || focusedSlot !== undefined) swap(hovered ?? Number(focusedSlot), slot);
      else inspect(slot);
    } else select(slot);
  }, true);

  window.addEventListener('wheel', event => {
    if (!enabled || event.ctrlKey || stage.classList.contains('focused') || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (document.pointerLockElement !== canvas) {
      if (target?.closest?.('#hud-members, #room-chat-messages, button, input, select, textarea, [contenteditable="true"]')) {
        if (!target.closest?.('#inventory-hud')) return;
      }
    }
    const now = event.timeStamp || performance.now();
    // Prefer exact Win32/Chromium wheelDeltaY (120 units per physical detent, immune to Windows 1-line/zoom scaling).
    let delta = 0, stepSize = 120;
    if (typeof event.wheelDeltaY === 'number' && event.wheelDeltaY !== 0) {
      delta = -event.wheelDeltaY;
      stepSize = 120;
    } else if (event.deltaY) {
      if (event.deltaMode === 1) { delta = event.deltaY * 40; stepSize = 100; }
      else if (event.deltaMode === 2) { delta = event.deltaY * 120; stepSize = 120; }
      else { delta = event.deltaY; stepSize = 80; }
    } else {
      return;
    }
    event.preventDefault();
    if (now - lastWheelTime > 180 || (wheelAccum && Math.sign(delta) !== Math.sign(wheelAccum))) wheelAccum = 0;
    lastWheelTime = now;
    wheelAccum += delta;
    let steps = Math.trunc(wheelAccum / stepSize);
    if (steps === 0 && event.deltaMode === 1 && Math.abs(event.deltaY) >= 1) {
      steps = Math.sign(event.deltaY);
      wheelAccum = 0;
    } else if (steps !== 0) {
      wheelAccum -= steps * stepSize;
    }
    if (steps !== 0) select(((selected + steps) % HOTBAR_SIZE + HOTBAR_SIZE) % HOTBAR_SIZE);
  }, { capture: true, passive: false });

  window.ticketInventory = {
    setTicket(value) {
      const next = value && typeof value.id === 'string' && value.id ? Object.freeze({ ...value }) : null;
      if (next?.id !== ticket?.id) {
        clearPointerDrag();
        if (ticketSlot >= HOTBAR_SIZE) {
          // Keep a ticket that the player placed in storage there.
          save();
        }
        if (next && inventory[ticketSlot]) {
          const free = Array.from({length: BAG_SIZE}, (_, slot) => slot)
            .find(slot => slot !== ticketSlot && !inventory[slot]);
          if (free !== undefined) inventory[free] = inventory[ticketSlot];
          delete inventory[ticketSlot];
          save();
        }
        selected = 0;
        inspectedSlot = ticketSlot;
        picked = null;
        message.textContent = '';
      }
      ticket = next;
      if (ticket) refreshModelIcons(['ticket']);
      renderTicket();
      renderSlots();
      emitChange();
    },
    useProfile(roomId, player, remote) {
      const key = 'cinema-inventory:' + JSON.stringify([roomId, player]);
      if (key !== profileKey) {
        clearPointerDrag();
        picked = hovered = null;
        restore(key, remote);
        inspectedSlot = ticketSlot;
        renderTicket();
        renderSlots();
        emitChange();
      }
      emitGear();
    },
    gear,
    setEnabled(value) {
      enabled = Boolean(value);
      hud.hidden = !enabled;
      if (!enabled) {
        window.cinemaPropEditor?.close();
        close();
      }
      emitChange();
    },
    isHeld: held,
    heldItem,
    editHeld: () => edit(heldItem()),
    isOpen: () => dialog.open,
    open,
    close
  };
  hud.hidden = false;
  restore(profileKey);
  renderSlots();
})();
