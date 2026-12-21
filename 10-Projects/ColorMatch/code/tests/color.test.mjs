import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciede2000, hexToLab, normalizeHex, rgbToHex, hexToRgb, matchQuality } from '../js/color.js';
import { rankMarkers, resolveItem, averageColor } from '../js/matcher.js';
import { sanitizeState, compareNumbers, nextNumber } from '../js/store.js';

// Reference pairs from Sharma, Wu, Dalal (2005) CIEDE2000 test data.
const SHARMA = [
  [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
  [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
  [[50, 0, 0], [50, -1, 2], 2.3669],
  [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
  [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
  [[50, 2.5, 0], [73, 25, -18], 27.1492],
  [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
];

test('CIEDE2000 matches Sharma reference data', () => {
  for (const [a, b, expected] of SHARMA) {
    assert.ok(Math.abs(ciede2000(a, b) - expected) < 1e-4, `${a} vs ${b}: ${ciede2000(a, b)} != ${expected}`);
    assert.ok(Math.abs(ciede2000(b, a) - expected) < 1e-4, 'symmetry');
  }
});

test('hex -> Lab for known colours', () => {
  const [L, a, b] = hexToLab('#ffffff');
  assert.ok(Math.abs(L - 100) < 0.01 && Math.abs(a) < 0.01 && Math.abs(b) < 0.01);
  const red = hexToLab('#ff0000');
  assert.ok(Math.abs(red[0] - 53.24) < 0.05);
  assert.ok(Math.abs(red[1] - 80.09) < 0.1);
  assert.ok(Math.abs(red[2] - 67.2) < 0.1);
});

test('hex helpers', () => {
  assert.equal(normalizeHex('ABC'), '#aabbcc');
  assert.equal(normalizeHex(' #12AB9f '), '#12ab9f');
  assert.equal(normalizeHex('xyz'), null);
  assert.deepEqual(hexToRgb('#102030'), [16, 32, 48]);
  assert.equal(rgbToHex([16.4, 32, 300]), '#1020ff');
});

test('match quality thresholds', () => {
  assert.equal(matchQuality(0.5).level, 'perfect');
  assert.equal(matchQuality(20).level, 'bad');
});

const markers = [
  { id: 'r', code: 'R1', hex: '#e02020' },
  { id: 'b', code: 'B1', hex: '#2040e0' },
  { id: 'o', code: 'O1', hex: '#f08030' },
];

test('rankMarkers puts the closest marker first', () => {
  const ranked = rankMarkers('#e8402a', markers);
  assert.equal(ranked[0].marker.id, 'r');
  assert.equal(ranked.at(-1).marker.id, 'b');
});

test('resolveItem honours a pinned marker and falls back when it is gone', () => {
  assert.equal(resolveItem({ hex: '#e8402a', markerId: 'o' }, markers).chosen.marker.id, 'o');
  assert.equal(resolveItem({ hex: '#e8402a', markerId: 'gone' }, markers).chosen.marker.id, 'r');
  assert.equal(resolveItem({ hex: '#e8402a' }, []).chosen, null);
});

test('averageColor averages a pixel square', () => {
  // 2x1 image: red and blue pixels
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
  assert.deepEqual(averageColor(data, 2, 1, 0, 0, 1), [127.5, 0, 127.5]);
});

test('sanitizeState cleans untrusted input', () => {
  const s = sanitizeState({
    markers: [{ id: 'a', code: 'R1', hex: 'F00' }, { id: 'bad', hex: 'nope' }],
    books: [{ id: 'k', title: '', items: [
      { id: 'i1', number: 3, hex: '#00ff00', markerId: 'a', done: true },
      { id: 'i2', number: 4, hex: '#00ff00', markerId: 'bad' },
      { id: 'i3', number: '', hex: '#00ff00' },
    ] }],
    activeBookId: 'missing',
  });
  assert.equal(s.markers.length, 1);
  assert.equal(s.markers[0].hex, '#ff0000');
  assert.equal(s.books[0].title, 'Без назви');
  assert.equal(s.books[0].items.length, 2);
  assert.equal(s.books[0].items[1].markerId, null);
  assert.equal(s.activeBookId, 'k');
  assert.throws(() => sanitizeState(null));
});

test('legend numbers sort naturally and auto-increment', () => {
  assert.deepEqual(['10', '2', '1'].sort(compareNumbers), ['1', '2', '10']);
  assert.equal(nextNumber([{ number: '7' }, { number: '12' }]), '13');
  assert.equal(nextNumber([]), '1');
});
