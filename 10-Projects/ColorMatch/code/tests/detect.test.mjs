import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSwatches, estimatePaper, orderSwatches, extractPalette } from '../js/detect.js';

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

// Hachette-style page: grey drawing lines enclose paper areas of every size;
// the legend below is a row of coloured squares with a digit inside.
test('detectSwatches ignores paper areas enclosed by drawing lines', () => {
  const w = 600, h = 300;
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, c) => {
    const i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, [230 - x / 30, 226 - x / 30, 228 - x / 30]);
  const line = [150, 148, 150];
  const box = (x0, y0, bw, bh) => {
    for (let t = 0; t < 3; t++) {
      for (let x = x0; x < x0 + bw; x++) { put(x, y0 + t, line); put(x, y0 + bh - 1 - t, line); }
      for (let y = y0; y < y0 + bh; y++) { put(x0 + t, y, line); put(x0 + bw - 1 - t, y, line); }
    }
  };
  // the drawing: closed outlines, some the size of a legend square
  [[20, 20, 30, 30], [70, 15, 26, 40], [120, 30, 60, 50], [200, 20, 28, 28], [260, 40, 40, 30],
    [330, 15, 24, 34], [380, 30, 90, 70], [500, 20, 32, 32], [40, 90, 50, 60], [150, 110, 30, 30]].forEach(([x, y, bw, bh]) => box(x, y, bw, bh));
  const colours = [[40, 40, 40], [120, 110, 115], [190, 110, 150], [130, 75, 55], [240, 200, 60], [120, 160, 215], [90, 150, 80]];
  colours.forEach((c, k) => {
    const x0 = 30 + k * 70, y0 = 220;
    for (let y = y0; y < y0 + 30; y++) for (let x = x0; x < x0 + 30; x++) put(x, y, c);
    for (let y = y0 + 8; y < y0 + 22; y++) put(x0 + 15, y, [255, 255, 255]); // the digit
  });
  // Camera blur: a photographed line is soft, lighter grey at its sides.
  for (let pass = 0; pass < 2; pass++) {
    const src = data.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += src[((y + dy) * w + x + dx) * 4 + c];
      data[(y * w + x) * 4 + c] = sum / 9;
    }
  }
  const { swatches } = detectSwatches(data, w, h, { mode: 'swatches' });
  assert.equal(swatches.length, colours.length, JSON.stringify(swatches.map((s) => [s.x, s.y, s.w, s.h])));
  swatches.forEach((s) => assert.ok(s.y >= 215));
});

// A coloured picture: big fills, black outlines, a very dark coloured nose.
function makePicture() {
  const w = 300, h = 300;
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, c) => {
    const i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, [235, 235, 238]);
  for (let y = 20; y < 280; y++) for (let x = 20; x < 280; x++) put(x, y, x < 150 ? [210, 110, 155] : [237, 197, 155]);
  for (let y = 120; y < 170; y++) for (let x = 120; x < 180; x++) put(x, y, [58, 36, 48]); // the nose
  for (let t = 0; t < 3; t++) for (let k = 20; k < 280; k++) { put(150 + t, k, [12, 10, 10]); put(k, 200 + t, [12, 10, 10]); }
  return { data, w, h };
}

test('a coloured picture is recognised as a picture, not a card', () => {
  const { data, w, h } = makePicture();
  assert.equal(detectSwatches(data, w, h, { mode: 'swatches' }).picture, true);
  const card = makePage();
  assert.equal(detectSwatches(card.data, card.w, card.h).picture, false);
});

test('extractPalette keeps a dark coloured fill but drops black outlines', () => {
  const { data, w, h } = makePicture();
  const { colors } = extractPalette(data, w, h, { count: 8 });
  const dark = colors.filter((c) => Math.max(...c.raw) < 80);
  assert.equal(dark.length, 1, JSON.stringify(colors.map((c) => c.raw)));
  assert.ok(dark[0].raw[0] - dark[0].raw[1] > 12, 'the nose keeps its purple tint');
});

// A photographed dark legend square has a soft grey rim; the white balance
// must use the paper past it, or the dark colour comes out washed out.
test('a dark patch with a blurred rim keeps its dark colour', () => {
  const w = 400, h = 160, paper = [220, 219, 224];
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, c) => { const i = (y * w + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, paper);
  const cols = [[75, 78, 70], [140, 90, 100], [240, 205, 90], [100, 120, 75], [130, 150, 175]];
  cols.forEach((c, k) => { for (let y = 60; y < 100; y++) for (let x = 30 + k * 72; x < 70 + k * 72; x++) put(x, y, c); });
  for (let pass = 0; pass < 3; pass++) {
    const src = data.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += src[((y + dy) * w + x + dx) * 4 + c];
      data[(y * w + x) * 4 + c] = sum / 9;
    }
  }
  const { swatches } = detectSwatches(data, w, h);
  assert.equal(swatches.length, cols.length);
  const want = cols[0].map((v, c) => (v / paper[c]) * 255);
  swatches[0].rgb.forEach((v, c) => assert.ok(Math.abs(v - want[c]) < 12, `${swatches[0].rgb} vs ${want.map(Math.round)}`));
});

// A legend photographed at a slant: tilted squares (diamonds at 45°), larger
// towards the camera, each with a big letter that touches nothing, on a page
// full of drawing lines. Found in order along the row, whatever the angle.
function makeTiltedLegend(angle) {
  const w = 700, h = 520;
  const data = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, [224, 224, 228]);
  // drawing: grey loops
  for (let k = 0; k < 14; k++) {
    const cx = 60 + ((k * 137) % 580), cy = 40 + ((k * 89) % 180), r = 25 + (k % 4) * 12;
    for (let t = 0; t < 628; t++) for (let d = 0; d < 2; d++) put(Math.round(cx + (r + d) * Math.cos(t / 100)), Math.round(cy + (r + d) * 0.7 * Math.sin(t / 100)), [120, 120, 125]);
  }
  const colours = [[30, 30, 32], [140, 160, 200], [100, 120, 170], [60, 62, 66], [140, 110, 85], [95, 70, 55], [215, 200, 40], [215, 110, 40], [150, 50, 45], [60, 110, 60], [80, 80, 140], [85, 70, 120]];
  const a = (angle * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
  const halves = colours.map((_, k) => 17 + k * 0.7); // perspective: nearer ones bigger
  const steps = halves.map((hf) => hf * 2.7);
  const total = steps.reduce((a, b) => a + b, 0);
  let t = -total / 2;
  colours.forEach((c, k) => {
    const half = halves[k];
    t += steps[k] / 2;
    const cx = 350 + t * ux, cy = 350 + t * uy * 0.55; // flattened by the camera angle
    t += steps[k] / 2;
    for (let y = -half * 1.5; y <= half * 1.5; y++) for (let x = -half * 1.5; x <= half * 1.5; x++) {
      const rx = x * ux + y * uy, ry = -x * uy + y * ux; // square aligned with the row
      if (Math.abs(rx) <= half && Math.abs(ry) <= half) {
        const letter = Math.abs(rx) < half * 0.12 && Math.abs(ry) < half * 0.6; // a bar of a letter
        put(Math.round(cx + x), Math.round(cy + y), letter ? [235, 235, 235] : c);
      }
    }
  });
  // camera blur
  for (let pass = 0; pass < 2; pass++) {
    const src = data.slice();
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) for (let ch = 0; ch < 3; ch++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += src[((y + dy) * w + x + dx) * 4 + ch];
      data[(y * w + x) * 4 + ch] = sum / 9;
    }
  }
  return { data, w, h, colours };
}

for (const angle of [-40, -15, 0, 30, 45]) {
  test(`a legend tilted by ${angle}° is found whole and in order`, () => {
    const { data, w, h, colours } = makeTiltedLegend(angle);
    const r = detectSwatches(data, w, h);
    assert.equal(r.swatches.length, colours.length, `${angle}°: ${r.swatches.length} ${JSON.stringify(r.dbg)}`);
    assert.equal(r.layout, 'lines');
    r.swatches.forEach((s, k) => {
      const d = s.raw.reduce((sum, v, c) => sum + Math.abs(v - colours[k][c]), 0);
      assert.ok(d < 45, `${angle}° #${k}: ${s.raw} vs ${colours[k]}`);
    });
  });
}
