import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const page = vm.createContext({});
vm.runInContext(readFileSync(new URL('../room-client.js', import.meta.url), 'utf8'), page);
function labels(names) {
  const result = page.playerNameLabels(names.map((name, id) => ({name, id})));
  return names.map((_, id) => result.get(id));
}

test('head labels count visible characters and append duplicate numbers after truncating', () => {
  const eight = '一二三四五六七八', long = eight + '九';
  assert.deepEqual(labels([eight, long, long, eight, eight + '十']), [
    eight + '#1', '一二三四五六七...#1', '一二三四五六七...#2', eight + '#2', '一二三四五六七...'
  ]);
  assert.deepEqual(labels([long]), ['一二三四五六七...']);
  const mixed = '星球⚽️看台𠮷光';
  assert.deepEqual(labels([mixed + '夜', mixed + '之夜']), [mixed + '夜', mixed + '...']);
});

test('head labels share sixteen half-width units across Latin and Chinese names', () => {
  const english = 'ABCDEFGHIJKLMNOP';
  const mixed = '星河看台ABCDEFGH';
  assert.deepEqual(labels([english, english+'Q', english+'Q', mixed, mixed+'I']), [
    english, 'ABCDEFGHIJKLMN...#1', 'ABCDEFGHIJKLMN...#2', mixed, '星河看台ABCDEF...'
  ]);
  assert.deepEqual(labels(['ABCDEFGHIJKLM中OP', 'ABCDEFGHIJKLMNOe\u0301']), [
    'ABCDEFGHIJKLM...', 'ABCDEFGHIJKLMNOe\u0301'
  ]);
});
