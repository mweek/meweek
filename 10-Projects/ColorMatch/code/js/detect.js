// Find colour swatches on a photo: legend circles/squares of a colouring page,
// or marker swatches on a test sheet. Pure functions over RGBA pixel arrays,
// so they run the same in the browser and in node tests.

// Estimate the paper colour: the average of the brightest, least saturated pixels.
export function estimatePaper(data, width, height, rect = null) {
  const { x0, y0, x1, y1 } = bounds(width, height, rect);
  const lum = [];
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 40000)));
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max - min < 40) lum.push([r + g + b, r, g, b]);
    }
  }
  if (!lum.length) return [255, 255, 255];
  lum.sort((a, b) => b[0] - a[0]);
  const top = lum.slice(Math.floor(lum.length * 0.02), Math.max(2, Math.floor(lum.length * 0.2)));
  const avg = [0, 0, 0];
  for (const p of top) { avg[0] += p[1]; avg[1] += p[2]; avg[2] += p[3]; }
  return avg.map((v) => v / top.length);
}

function bounds(width, height, rect) {
  if (!rect) return { x0: 0, y0: 0, x1: width, y1: height };
  const c = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  return { x0: c(rect.x, width), y0: c(rect.y, height), x1: c(rect.x + rect.w, width), y1: c(rect.y + rect.h, height) };
}

const PRESETS = {
  // Legend swatches: compact blobs (circles, squares, drops).
  legend: { minArea: 0.0006, maxArea: 0.08, minFill: 0.5, maxAspect: 2.6 },
  // Marker test sheets: strokes and scribbles may be long and ragged.
  swatches: { minArea: 0.0008, maxArea: 0.2, minFill: 0.3, maxAspect: 7 },
};

// Returns { paper, swatches: [{x, y, w, h, cx, cy, area, rgb, raw}] } in reading order.
// rgb is white-balanced to pure white; raw is the photo's own average.
export function detectSwatches(data, width, height, opts = {}) {
  const p = { ...PRESETS[opts.mode || 'legend'], ...opts };
  const { x0, y0, x1, y1 } = bounds(width, height, opts.rect);
  const paper = opts.paper || estimatePaper(data, width, height, opts.rect);
  const total = (x1 - x0) * (y1 - y0);
  if (total <= 0) return { paper, swatches: [] };

  // White-balanced copy and "ink" mask (pixels clearly different from paper).
  const n = width * height;
  const wb = new Float32Array(n * 3);
  const ink = new Uint8Array(n);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const k = y * width + x, i = k * 4;
      const r = Math.min(255, (data[i] / Math.max(paper[0], 1)) * 255);
      const g = Math.min(255, (data[i + 1] / Math.max(paper[1], 1)) * 255);
      const b = Math.min(255, (data[i + 2] / Math.max(paper[2], 1)) * 255);
      wb[k * 3] = r; wb[k * 3 + 1] = g; wb[k * 3 + 2] = b;
      const d = Math.hypot(255 - r, 255 - g, 255 - b);
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      ink[k] = d > 42 || chroma > 38 ? 1 : 0;
    }
  }

  // Region growing: neighbours join while their colour stays close to the
  // region's running mean, so a black outline or digit does not merge with
  // the coloured swatch around it.
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const found = [];
  const tol = opts.tolerance ?? 34;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const seed = y * width + x;
      if (!ink[seed] || label[seed] !== -1) continue;
      const id = found.length;
      let sp = 0, area = 0, sr = 0, sg = 0, sb = 0, rr = 0, rg = 0, rb = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      stack[sp++] = seed;
      label[seed] = id;
      while (sp) {
        const k = stack[--sp];
        const kx = k % width, ky = (k - kx) / width;
        area++;
        sr += wb[k * 3]; sg += wb[k * 3 + 1]; sb += wb[k * 3 + 2];
        rr += data[k * 4]; rg += data[k * 4 + 1]; rb += data[k * 4 + 2];
        if (kx < minX) minX = kx; if (kx > maxX) maxX = kx;
        if (ky < minY) minY = ky; if (ky > maxY) maxY = ky;
        const mr = sr / area, mg = sg / area, mb = sb / area;
        const nb = [kx > x0 ? k - 1 : -1, kx < x1 - 1 ? k + 1 : -1, ky > y0 ? k - width : -1, ky < y1 - 1 ? k + width : -1];
        for (const q of nb) {
          if (q < 0 || !ink[q] || label[q] !== -1) continue;
          if (Math.hypot(wb[q * 3] - mr, wb[q * 3 + 1] - mg, wb[q * 3 + 2] - mb) > tol) continue;
          label[q] = id;
          stack[sp++] = q;
        }
      }
      found.push({ area, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, rgb: [sr / area, sg / area, sb / area], raw: [rr / area, rg / area, rb / area] });
    }
  }

  const minArea = Math.max(24, p.minArea * total);
  const maxArea = p.maxArea * total;
  let swatches = found.filter((s) => {
    if (s.area < minArea || s.area > maxArea) return false;
    const fill = s.area / (s.w * s.h);
    const aspect = Math.max(s.w / s.h, s.h / s.w);
    return fill >= p.minFill && aspect <= p.maxAspect;
  });
  swatches = swatches.map((s) => ({
    ...s,
    cx: s.x + s.w / 2,
    cy: s.y + s.h / 2,
    rgb: s.rgb.map((v) => Math.round(v)),
  }));
  return { paper, swatches: orderSwatches(swatches, opts.order || 'rows') };
}

// Reading order: rows top-to-bottom then left-to-right, or columns.
export function orderSwatches(list, order = 'rows') {
  if (!list.length) return list;
  const [a, b, size] = order === 'columns' ? ['cx', 'cy', 'w'] : ['cy', 'cx', 'h'];
  const typical = list.map((s) => s[size]).sort((m, n) => m - n)[Math.floor(list.length / 2)];
  const sorted = [...list].sort((m, n) => m[a] - n[a]);
  const lines = [];
  for (const s of sorted) {
    const line = lines.find((l) => Math.abs(l.pos - s[a]) < typical * 0.6);
    if (line) {
      line.items.push(s);
      line.pos = line.items.reduce((sum, it) => sum + it[a], 0) / line.items.length;
    } else lines.push({ pos: s[a], items: [s] });
  }
  lines.sort((m, n) => m.pos - n.pos);
  return lines.flatMap((l) => l.items.sort((m, n) => m[b] - n[b]));
}
