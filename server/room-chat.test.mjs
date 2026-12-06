import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function makeEl(id = '') {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    hidden: false,
    value: '',
    textContent: '',
    scrollTop: 0,
    scrollHeight: 120,
    selectionStart: null,
    selectionEnd: null,
    tabIndex: 0,
    children: [],
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    setAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    get firstElementChild() { return this.children[0] || null; },
    remove() {},
    focus() {},
    setSelectionRange() {},
    closest() { return null; },
    matches() { return false; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn(ev);
    }
  };
  return el;
}

test('room chat auto-shows in peek mode on incoming or sent messages and hides after 30s', () => {
  const els = new Map([
    ['stage', makeEl('stage')],
    ['room-chat', makeEl('room-chat')],
    ['room-chat-input', makeEl('room-chat-input')],
    ['room-chat-form', makeEl('room-chat-form')],
    ['room-chat-messages', makeEl('room-chat-messages')],
    ['room-chat-status', makeEl('room-chat-status')],
    ['broadcast-layer', makeEl('broadcast-layer')],
    ['game', makeEl('game')],
    ['huya-frame', makeEl('huya-frame')]
  ]);
  const winListeners = new Map();
  const timers = new Map();
  let nextTimerId = 1;
  const windowObj = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return !ev.defaultPrevented;
    }
  };
  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      this.cancelable = !!init.cancelable;
      this.defaultPrevented = false;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  }
  const documentObj = {
    getElementById: id => els.get(id) || null,
    querySelector: () => null,
    addEventListener() {},
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0, height: 0, id: '', setAttribute() {},
          getContext: () => ({ font: '', measureText: t => ({ width: t.length * 16 }), clearRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {}, arc() {}, fillText() {} })
        };
      }
      return makeEl(tag);
    },
    createTextNode: text => ({ text })
  };
  const ctx = {
    window: windowObj,
    document: documentObj,
    performance: { now: () => 1000 },
    CustomEvent,
    Event: CustomEvent,
    WeakSet,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.runInNewContext(readFileSync(new URL('../room-chat.js', import.meta.url), 'utf8'), ctx);

  const panel = els.get('room-chat');
  const form = els.get('room-chat-form');
  const input = els.get('room-chat-input');

  // Hidden by default before any message arrives.
  assert.equal(panel.hidden, true);
  assert.equal(panel.classList.contains('peek'), false);

  // Incoming message triggers 30s read-only peek mode (form stays hidden).
  windowObj.dispatchEvent(new CustomEvent('cinema-chat-message', {
    detail: { sender: 'Alice', text: '冲冲冲', color: '#15baa5', time: Date.now() }
  }));
  assert.equal(panel.hidden, false);
  assert.equal(panel.classList.contains('peek'), true);
  assert.equal(form.hidden, true);
  assert.equal(timers.size, 1);
  const [[firstId, firstTimer]] = [...timers.entries()];
  assert.equal(firstTimer.ms, 30000);

  // Another message resets the 30s timer.
  windowObj.dispatchEvent(new CustomEvent('cinema-chat-message', {
    detail: { sender: 'Bob', text: '来了', color: '#e6b422', time: Date.now() }
  }));
  assert.equal(timers.has(firstId), false);
  assert.equal(timers.size, 1);

  // After 30s of inactivity, chat panel hides again.
  const [[, activeTimer]] = [...timers.entries()];
  activeTimer.fn();
  assert.equal(panel.hidden, true);
  assert.equal(panel.classList.contains('peek'), false);

  // Enter opens input form; sending closes input form while keeping peek mode active for 30s.
  windowObj.dispatchEvent({ type: 'keydown', key: 'Enter', target: els.get('game'), preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(panel.hidden, false);
  assert.equal(panel.classList.contains('peek'), false);
  assert.equal(form.hidden, false);

  input.value = '好球';
  form.dispatch('submit', { preventDefault() {} });
  assert.equal(panel.hidden, false);
  assert.equal(panel.classList.contains('peek'), true);
  assert.equal(form.hidden, true);
});
