import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSwatches, estimatePaper, orderSwatches } from '../js/detect.js';

// Synthetic "photo": warm-tinted paper, a black drawing line, and a legend of
// coloured circles with dark digits inside, in two rows.
function makePage() {
  const w = 400, h = 300;
  const data = new Uint8ClampedArray(w * h * 4);
  const paper = [232, 222, 200];
  const put = (x, y, c) => {
    const i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, paper);
  // drawing outline: long thin black curve
  for (let x = 20; x < 380; x++) {
    const y = Math.round(60 + 30 * Math.sin(x / 30));
    put(x, y, [20, 20, 20]); put(x, y + 1, [20, 20, 20]);
  }
  const colours = [[200, 40, 60], [40, 120, 200], [230, 200, 30], [60, 160, 80], [150, 80, 170], [240, 140, 40]];
  colours.forEach((c, k) => {
    const cx = 60 + (k % 3) * 120 + (k >= 3 ? 4 : 0), cy = 170 + Math.floor(k / 3) * 70, r = 18;
    for (let y = cy - r; y <= cy + r; y++)
      for (let x = cx - r; x <= cx + r; x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) put(x, y, c);
    // digit-like dark mark in the middle
    for (let y = cy - 5; y <= cy + 5; y++) put(cx, y, [25, 25, 25]);
  });
  return { data, w, h, paper, colours };
}

test('estimatePaper finds the tinted paper colour', () => {
  const { data, w, h, paper } = makePage();
  const est = estimatePaper(data, w, h);
  est.forEach((v, i) => assert.ok(Math.abs(v - paper[i]) < 3, `${est} vs ${paper}`));
});

test('detectSwatches finds legend circles in reading order with white-balanced colours', () => {
  const { data, w, h, colours, paper } = makePage();
  const { swatches: found } = detectSwatches(data, w, h);
  assert.equal(found.length, colours.length, JSON.stringify(found.map((f) => [f.cx, f.cy, f.area])));
  found.forEach((s, k) => {
    const expected = colours[k].map((v, i) => Math.min(255, (v / paper[i]) * 255));
    s.rgb.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 6, `swatch ${k}: ${s.rgb} vs ${expected}`));
  });
});

test('detectSwatches respects a selected area', () => {
  const { data, w, h } = makePage();
  const { swatches: found } = detectSwatches(data, w, h, { rect: { x: 0, y: 140, w: 400, h: 60 } });
  assert.equal(found.length, 3);
});

test('orderSwatches supports columns', () => {
  const pts = [{ cx: 10, cy: 10, w: 5, h: 5 }, { cx: 10, cy: 40, w: 5, h: 5 }, { cx: 50, cy: 10, w: 5, h: 5 }];
  assert.deepEqual(orderSwatches(pts, 'columns').map((p) => [p.cx, p.cy]), [[10, 10], [10, 40], [50, 10]]);
  assert.deepEqual(orderSwatches(pts, 'rows').map((p) => [p.cx, p.cy]), [[10, 10], [50, 10], [10, 40]]);
});

test('extractPalette finds the fill colours of a coloured picture, not lines or paper', async () => {
  const { extractPalette } = await import('../js/detect.js');
  const w = 300, h = 200;
  const data = new Uint8ClampedArray(w * h * 4);
  const paper = [240, 236, 228];
  const fills = [[220, 60, 70], [60, 140, 210], [250, 210, 60]];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let c = paper;
      if (y > 20 && y < 180) c = x < 100 ? fills[0] : x < 200 ? fills[1] : fills[2];
      if (x % 100 < 2 || y === 20 || y === 21 || y === 180) c = [25, 25, 25]; // outlines
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  const { colors } = extractPalette(data, w, h, { count: 6 });
  assert.equal(colors.length, 3, JSON.stringify(colors.map((c) => c.raw)));
  for (const f of fills) {
    assert.ok(colors.some((c) => c.raw.every((v, i) => Math.abs(v - f[i]) < 4)), `missing ${f}`);
  }
});

test('detectSwatches completes a dense grid with pale and white cells', async () => {
  const w = 520, h = 300;
  const data = new Uint8ClampedArray(w * h * 4);
  const paper = [225, 220, 214];
  const put = (x, y, c) => { const i = (y * w + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, paper);
  const cells = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 8; c++) {
      if (r === 4 && c > 2) continue; // partial last row
      const pale = (r * 8 + c) % 7 === 3;
      const col = pale ? [222, 214, 200] : [(c * 31 + 40) % 220, (r * 53 + 70) % 220, ((r + c) * 37 + 30) % 220];
      cells.push(col);
      const x0 = 20 + c * 60, y0 = 20 + r * 55;
      for (let y = y0; y < y0 + 30; y++) for (let x = x0; x < x0 + 48; x++) put(x, y, col);
      for (let x = x0 + 4; x < x0 + 30; x += 3) put(x, y0 + 40, [70, 70, 70]); // caption
    }
  }
  const { swatches } = detectSwatches(data, w, h, { mode: 'swatches' });
  assert.equal(swatches.length, cells.length);
  swatches.forEach((s, n) => s.raw.forEach((v, i) => assert.ok(Math.abs(v - cells[n][i]) < 3, `cell ${n}: ${s.raw} vs ${cells[n]}`)));
});
