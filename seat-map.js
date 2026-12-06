window.createSeatPicker = function (plan, dialog) {
  'use strict';
  const map = dialog.querySelector('#seat-map');
  const detail = dialog.querySelector('#seat-map-detail');
  const byLabel = new Map(plan.seats.map(s => [s.label, s]));
  const buttons = new Map();
  const center = row => row.seats.reduce((a, b) => Math.abs(a.x) < Math.abs(b.x) ? a : b);
  const centreRows = plan.rows.filter(row => row.seats.some(s => s.block === 'center'));
  const quick = {
    front: center(centreRows[0]),
    middle: center(centreRows[Math.floor(centreRows.length / 2)]),
    back: center(centreRows.at(-1)),
  };
  const rowOrder = plan.rows.map(row => [...row.seats].sort((a, b) => a.x - b.x));
  const maxSide = Math.max(...plan.seats.map(s => Math.abs(s.x))) + 0.3;
  let active = quick.middle;
  let selected;
  let occupied = new Map();

  function describe(s) {
    const person = occupied.get(s.label);
    detail.textContent = s.label + (selected === s ? ' · 你的座位' : person ? ' · 已占用' : ' · 空座');
  }

  function moveFocus(s, focus = true) {
    buttons.get(active.label).tabIndex = -1;
    active = s;
    const button = buttons.get(s.label);
    button.tabIndex = 0;
    if (focus) button.focus();
    describe(s);
  }
  for (const [i, row] of plan.rows.entries()) {
    const line = document.createElement('div');
    line.className = 'map-line';
    line.setAttribute('role', 'group');
    line.setAttribute('aria-label', row.label + ' 排');
    const label = document.createElement('span');
    label.className = 'map-label';
    label.textContent = row.label;
    line.append(label);
    for (const s of rowOrder[i]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.seat = s.label;
      button.title = row.label + ' 排 ' + s.number + ' 座';
      button.setAttribute('aria-label', button.title);
      button.textContent = s.number;
      button.tabIndex = -1;
      button.style.left = (50 + 48 * s.x / maxSide) + '%';
      button.addEventListener('focus', () => describe(s));
      line.append(button);
      buttons.set(s.label, button);
    }
    map.append(line);
  }
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.zone) {
      const seat = quick[button.dataset.zone];
      moveFocus(seat);
      buttons.get(seat.label).scrollIntoView({ block: 'nearest', inline: 'center' });
    }
    else if (button.dataset.seat) moveFocus(byLabel.get(button.dataset.seat));
    else if (button.id === 'close-picker') dialog.close();
  });
  map.addEventListener('keydown', e => {
    if (!e.target.dataset.seat || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
    e.preventDefault();
    const s = byLabel.get(e.target.dataset.seat);
    const rowIndex = plan.rows.findIndex(r => r.label === s.row);
    const ordered = rowOrder[rowIndex];
    if (e.key === 'Home' || e.key === 'End') return moveFocus(e.key === 'Home' ? ordered[0] : ordered.at(-1));
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const index = ordered.indexOf(s) + (e.key === 'ArrowLeft' ? -1 : 1);
      return moveFocus(ordered[index] || s);
    }
    const next = rowOrder[rowIndex + (e.key === 'ArrowUp' ? -1 : 1)];
    if (next) moveFocus(next.reduce((a,b) => Math.abs(a.x-s.x) < Math.abs(b.x-s.x) ? a : b));
  });
  function setOccupied(current) {
    for (const label of new Set([...occupied.keys(), ...current.keys()])) {
      const b = buttons.get(label);
      if (!b) continue;
      b.dataset.occupied = String(current.has(label));
      b.title = b.getAttribute('aria-label') + (current.has(label) ? ' · 已占用' : ' · 空座');
    }
    occupied = current;
    if (dialog.open) describe(active);
  }
  return {setOccupied, open(seat) {
    if (selected) buttons.get(selected.label).removeAttribute('aria-current');
    selected = seat;
    if (seat) buttons.get(seat.label).setAttribute('aria-current', 'true');
    moveFocus(seat || quick.middle, false);
    dialog.showModal();
    const scroll = map.parentElement;
    scroll.scrollLeft = (scroll.scrollWidth - scroll.clientWidth) / 2;
  } };
};
