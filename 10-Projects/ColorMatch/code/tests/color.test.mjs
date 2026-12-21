import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciede2000, hexToLab, normalizeHex, rgbToHex, hexToRgb, matchQuality } from '../js/color.js';
import { createMatcher, parseRecipe, averageColor } from '../js/matcher.js';
import { onPaper, whiteBalance, defaultSettings } from '../js/paper.js';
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
  { id: 'r', code: 'R1', hex: '#e02020', source: 'nominal' },
  { id: 'b', code: 'B1', hex: '#2040e0', source: 'nominal' },
  { id: 'o', code: 'O1', hex: '#f08030', source: 'nominal' },
  { id: 'y', code: 'Y1', hex: '#f5d90a', source: 'nominal' },
  { id: 'c', code: 'B5', hex: '#1c7ed6', source: 'nominal' },
];
const settings = { ...defaultSettings(), medium: 'alcohol' }; // layering and mixing need transparent ink

test('paper model: ink on paper is lighter than nominal, more layers are darker', () => {
  const L = (hex) => hexToLab(hex)[0];
  const one = onPaper([markers[1]], settings, 1);
  const two = onPaper([markers[1]], settings, 2);
  assert.ok(L(one) > L('#2040e0'), 'one layer lighter than nominal');
  assert.ok(L(two) < L(one), 'two layers darker');
  // white ink on paper = the paper
  assert.equal(onPaper([{ id: 'w', hex: '#ffffff' }], settings, 1), settings.paper);
  // cream paper tints the result warmer (higher b*)
  const cream = onPaper([markers[1]], { ...settings, paper: '#efe4cc' }, 1);
  assert.ok(hexToLab(cream)[2] > hexToLab(one)[2]);
});

test('paper model: a swatch sampled from paper stays as is for one layer', () => {
  const sw = { id: 's', hex: '#88aadd', source: 'swatch' };
  const out = hexToLab(onPaper([sw], settings, 1));
  assert.ok(ciede2000(out, hexToLab('#88aadd')) < 0.5);
});

test('paper model: yellow under cyan-blue mixes to green', () => {
  const mix = hexToLab(onPaper([markers[3], markers[4]], settings, 1));
  const hue = (Math.atan2(mix[2], mix[1]) * 180) / Math.PI;
  assert.ok(hue > 100 && hue < 220, `hue ${hue}`);
});

test('white balance maps the tapped white to the paper colour', () => {
  assert.equal(whiteBalance([200, 190, 170], [200, 190, 170], '#f8f7f3'), '#f8f7f3');
});

test('matcher picks the closest on-paper recipe and honours pins', () => {
  const m = createMatcher(markers, settings);
  const red = onPaper([markers[0]], settings, 1);
  assert.equal(m.resolve({ hex: red }).chosen.key, '1:r');
  assert.equal(m.resolve({ hex: red, pick: '1:o' }).chosen.key, '1:o');
  assert.equal(m.resolve({ hex: red, pick: '1:gone' }).chosen.key, '1:r');
  const green = onPaper([markers[3], markers[4]], settings, 1);
  assert.equal(m.resolve({ hex: green }).chosen.kind, 'm');
  const darkBlue = onPaper([markers[1]], settings, 2);
  assert.equal(m.resolve({ hex: darkBlue }).chosen.key, '2:b');
  assert.equal(createMatcher([], settings).resolve({ hex: red }).chosen, null);
});

test('no layering for opaque media', () => {
  const m = createMatcher(markers, { ...settings, medium: 'gel' });
  const r = m.match('#3a8a3a');
  assert.ok(r.ranked.every((c) => c.kind === '1') && r.mixes.length === 0);
});

test('recipe keys parse', () => {
  assert.deepEqual(parseRecipe('m:a+b'), { kind: 'm', ids: ['a', 'b'] });
  assert.equal(parseRecipe('x:a'), null);
});

test('averageColor averages a pixel square', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
  assert.deepEqual(averageColor(data, 2, 1, 0, 0, 1), [127.5, 0, 127.5]);
});

test('sanitizeState cleans untrusted input and migrates v1', () => {
  const s = sanitizeState({
    markers: [{ id: 'a', code: 'R1', hex: 'F00' }, { id: 'bad', hex: 'nope' }],
    books: [{ id: 'k', title: '', pages: [{ id: 'p', imageId: '<x>' }, { id: 'q', imageId: 'img1' }], items: [
      { id: 'i1', number: 3, hex: '#00ff00', markerId: 'a', done: true },
      { id: 'i2', number: 4, hex: '#00ff00', pick: 'm:a+bad' },
      { id: 'i3', number: '', hex: '#00ff00' },
    ] }],
    activeBookId: 'missing',
    settings: { medium: 'lava', paper: 'xx' },
  });
  assert.equal(s.markers.length, 1);
  assert.equal(s.markers[0].hex, '#ff0000');
  assert.equal(s.markers[0].source, 'nominal');
  assert.equal(s.books[0].title, 'Без назви');
  assert.equal(s.books[0].items.length, 2);
  assert.equal(s.books[0].items[0].pick, '1:a');
  assert.equal(s.books[0].items[1].pick, null);
  assert.equal(s.books[0].pages.length, 1);
  assert.equal(s.settings.medium, 'acrylic');
  assert.equal(s.activeBookId, 'k');
  assert.throws(() => sanitizeState(null));
});

test('legend numbers sort naturally and auto-increment', () => {
  assert.deepEqual(['10', '2', '1'].sort(compareNumbers), ['1', '2', '10']);
  assert.equal(nextNumber([{ number: '7' }, { number: '12' }]), '13');
  assert.equal(nextNumber([]), '1');
});
