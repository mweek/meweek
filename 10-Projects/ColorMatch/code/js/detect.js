// Find colour swatches on a photo: legend circles/squares of a colouring page,
// marker swatch cards (dense grids of small rectangles), or a sheet of
// hand-made marker swatches. Pure functions over RGBA pixel arrays, so they
// run the same in the browser and in node tests.
//
// How it works:
// 1. Split the picture into flat regions: a pixel joins its neighbour's region
//    when there is no edge between them and the colour stays close to the
//    region's mean. Edges come from a small gradient filter, so pale pastel
//    swatches still separate from white paper.
// 2. Keep compact regions that are surrounded by paper (the light, neutral
//    ring just outside them) and are of the typical swatch size on this photo.
// 3. Colour = median of the region's inner pixels (immune to printed digits
//    and blurred edges), white-balanced against the paper right around it,
//    so shadows and uneven light across the sheet do not shift the colour.

const lumOf = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// Estimate the paper colour: the average of the brightest, least saturated pixels.
export function estimatePaper(data, width, height, rect = null) {
  const { x0, y0, x1, y1 } = bounds(width, height, rect);
  const lum = [];
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 60000)));
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max - min < 40 && max < 254) lum.push([lumOf(r, g, b), r, g, b]);
    }
  }
  if (!lum.length) return [255, 255, 255];
  lum.sort((a, b) => b[0] - a[0]);
  // Skip the very brightest (glare), then average a thin top slice: the sheet may
  // cover only a small part of the photo (wall, table, black screenshot bars).
  const from = Math.floor(lum.length * 0.003);
  const to = Math.max(from + 2, Math.floor(lum.length * 0.04));
  const top = lum.slice(from, to);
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
  legend: { maxArea: 0.08, minFill: 0.55, maxAspect: 3 },
  // Marker swatches: printed cards (rectangles) or hand-made strokes.
  swatches: { maxArea: 0.2, minFill: 0.35, maxAspect: 7 },
};

// Returns { paper, swatches: [{x, y, w, h, cx, cy, area, rgb, raw, white}] } in reading order.
// raw is the photo's own colour, white the paper right around it (for white balance),
// rgb the colour balanced so that this paper becomes pure white.
export function detectSwatches(data, width, height, opts = {}) {
  const p = { ...PRESETS[opts.mode || 'legend'], ...opts };
  const { x0, y0, x1, y1 } = bounds(width, height, opts.rect);
  const paper = opts.paper || estimatePaper(data, width, height, opts.rect);
  const total = (x1 - x0) * (y1 - y0);
  if (total <= 0) return { paper, swatches: [] };
  const paperLum = lumOf(...paper);

  // Light 3×3 blur first: camera noise and JPEG blocks are strongest in vivid
  // colours and would otherwise break a red swatch into crumbs.
  const n = width * height;
  const sm = new Float32Array(n * 3);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < y0 || yy >= y1) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < x0 || xx >= x1) continue;
          const i = (yy * width + xx) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; c++;
        }
      }
      const k = (y * width + x) * 3;
      sm[k] = r / c; sm[k + 1] = g / c; sm[k + 2] = b / c;
    }
  }

  // Edge map: colour change across two pixels, horizontally and vertically.
  const edge = new Uint8Array(n);
  const tGrad = p.edge ?? 28;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const k = y * width + x;
      const l = x > x0 ? k - 1 : k, r = x < x1 - 1 ? k + 1 : k;
      const u = y > y0 ? k - width : k, d = y < y1 - 1 ? k + width : k;
      let g = 0;
      for (let c = 0; c < 3; c++) {
        g += Math.abs(sm[r * 3 + c] - sm[l * 3 + c]) + Math.abs(sm[d * 3 + c] - sm[u * 3 + c]);
      }
      if (g > tGrad) edge[k] = 1;
    }
  }

  // Flat regions: flood fill through non-edge pixels while close to the mean.
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const regions = [];
  const tMean = p.tolerance ?? 36;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const seed = y * width + x;
      if (edge[seed] || label[seed] !== -1) continue;
      const id = regions.length;
      let sp = 0, area = 0, sr = 0, sg = 0, sb = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      stack[sp++] = seed;
      label[seed] = id;
      while (sp) {
        const k = stack[--sp];
        const kx = k % width, ky = (k - kx) / width;
        area++;
        mx += kx; my += ky; mxx += kx * kx; myy += ky * ky; mxy += kx * ky;
        sr += sm[k * 3]; sg += sm[k * 3 + 1]; sb += sm[k * 3 + 2];
        if (kx < minX) minX = kx; if (kx > maxX) maxX = kx;
        if (ky < minY) minY = ky; if (ky > maxY) maxY = ky;
        const mr = sr / area, mg = sg / area, mb = sb / area;
        const nb = [kx > x0 ? k - 1 : -1, kx < x1 - 1 ? k + 1 : -1, ky > y0 ? k - width : -1, ky < y1 - 1 ? k + width : -1];
        for (const q of nb) {
          if (q < 0 || edge[q] || label[q] !== -1) continue;
          const i = q * 3;
          if (Math.abs(sm[i] - mr) + Math.abs(sm[i + 1] - mg) + Math.abs(sm[i + 2] - mb) > tMean) continue;
          label[q] = id;
          stack[sp++] = q;
        }
      }
      regions.push({ id, ids: [id], area, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, mean: [sr / area, sg / area, sb / area], m: [mx, my, mxx, myy, mxy] });
    }
  }

  // Convex hull of the pixels labelled with any of `ids` inside box b: its
  // area, how much of its smallest enclosing rectangle (at any angle) it
  // fills, and that rectangle's aspect.
  const hullOf = (ids, b) => {
    const pts = [];
    for (let y = b.y; y < b.y + b.h; y++) {
      let lo = -1, hi = -1;
      for (let x = b.x; x < b.x + b.w; x++) if (ids.has(label[y * width + x])) { if (lo < 0) lo = x; hi = x; }
      if (lo >= 0) pts.push([lo, y], [hi + 1, y], [lo, y + 1], [hi + 1, y + 1]);
    }
    if (pts.length < 8) return null;
    pts.sort((a, c) => a[0] - c[0] || a[1] - c[1]);
    const cross = (o, a, c) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
    const chain = (list) => {
      const out = [];
      for (const q of list) {
        while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
        out.push(q);
      }
      out.pop();
      return out;
    };
    const hull = chain(pts).concat(chain(pts.slice().reverse()));
    let area = 0;
    for (let k = 0; k < hull.length; k++) {
      const a = hull[k], c = hull[(k + 1) % hull.length];
      area += a[0] * c[1] - c[0] * a[1];
    }
    area = Math.abs(area) / 2;
    if (area < 9) return null;
    // Smallest enclosing rectangle: one of its sides lies along a hull edge.
    let best = Infinity, aspect = 1;
    for (let k = 0; k < hull.length; k++) {
      const a = hull[k], c = hull[(k + 1) % hull.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (!len) continue;
      const ux = (c[0] - a[0]) / len, uy = (c[1] - a[1]) / len;
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const q of hull) {
        const u = q[0] * ux + q[1] * uy, v = -q[0] * uy + q[1] * ux;
        if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      const rect = (u1 - u0) * (v1 - v0);
      if (rect < best) { best = rect; aspect = Math.max(u1 - u0, v1 - v0) / Math.max(1, Math.min(u1 - u0, v1 - v0)); }
    }
    return { area, fill: area / best, aspect };
  };

  // Pieces of one patch cut apart by a big printed digit or letter: their boxes
  // overlap and their colour is the same. Join them back into one region.
  const minPx = Math.max(20, total * 0.00002);
  const maxPx = p.maxArea * total;
  const parts = regions.filter((r) => r.area >= minPx / 3 && r.area <= maxPx).sort((a, c) => a.x - c.x);
  const root = new Map(parts.map((r) => [r, r]));
  const find = (r) => { while (root.get(r) !== r) r = root.get(r); return r; };
  for (let a = 0; a < parts.length; a++) {
    const A = parts[a];
    for (let c = a + 1; c < parts.length && parts[c].x < A.x + A.w * 1.4; c++) {
      const C = parts[c];
      if (Math.abs(A.mean[0] - C.mean[0]) + Math.abs(A.mean[1] - C.mean[1]) + Math.abs(A.mean[2] - C.mean[2]) > 42) continue;
      // Halves of one patch round a letter overlap a lot along both axes;
      // letters of a printed caption side by side (or lines of text one
      // above another) barely overlap along one of them.
      const ix = Math.min(A.x + A.w, C.x + C.w) - Math.max(A.x, C.x), iy = Math.min(A.y + A.h, C.y + C.h) - Math.max(A.y, C.y);
      if (ix < 0.35 * Math.min(A.w, C.w) || iy < 0.35 * Math.min(A.h, C.h)) {
        // Side by side across a letter stroke: close, of a size, and together
        // one compact, nearly square shape that they mostly cover (two
        // neighbouring swatches make a 2:1 block; caption letters cover
        // little of their hull).
        if (ix < -0.4 * Math.min(A.w, C.w) || iy < -0.4 * Math.min(A.h, C.h)) continue;
        if (Math.max(A.area, C.area) > 3 * Math.min(A.area, C.area)) continue;
        const bx = Math.min(A.x, C.x), by = Math.min(A.y, C.y);
        const box = { x: bx, y: by, w: Math.max(A.x + A.w, C.x + C.w) - bx, h: Math.max(A.y + A.h, C.y + C.h) - by };
        const hl = hullOf(new Set([A.id, C.id]), box);
        if (!hl || (A.area + C.area) / hl.area < 0.5 || hl.fill < 0.8 || hl.aspect > 1.5) continue;
      }
      const ra = find(A), rc = find(C);
      if (ra !== rc) root.set(rc, ra);
    }
  }
  const joined = new Map();
  for (const r of parts) {
    const top = find(r);
    const g = joined.get(top);
    if (!g) { joined.set(top, { ...r, ids: [r.id], m: r.m.slice(), mean: r.mean.slice() }); continue; }
    const x1g = Math.max(g.x + g.w, r.x + r.w), y1g = Math.max(g.y + g.h, r.y + r.h);
    g.x = Math.min(g.x, r.x); g.y = Math.min(g.y, r.y); g.w = x1g - g.x; g.h = y1g - g.y;
    g.mean = g.mean.map((v, c) => (v * g.area + r.mean[c] * r.area) / (g.area + r.area));
    g.area += r.area;
    g.m = g.m.map((v, c) => v + r.m[c]);
    g.ids.push(r.id);
  }

  // Light, neutral pixel = paper (allowing for shade across the sheet).
  const isPaper = (i) => {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    return Math.max(r, g, b) - Math.min(r, g, b) < 34 && lumOf(r, g, b) > paperLum * 0.6;
  };

  // Shape at any angle. The holes are filled first (a printed digit or letter,
  // specks of glare): everything in the box that cannot be reached from its
  // border without crossing the region. Then the second moments of the filled
  // shape: a filled rectangle at any tilt (a square, a diamond) has
  // area = 12·√det(Σ), a disc 5% more; ragged or hollow shapes much less.
  const tiltOk = (r) => {
    // Box with a margin, region mask, then a closing (grow, then shrink back
    // by the same amount) to seal gaps where a letter touches the patch edge.
    const rad = Math.max(2, Math.round(Math.sqrt(r.area) * 0.15));
    const w = r.w + 4 * rad, h = r.h + 4 * rad, ox = r.x - 2 * rad, oy = r.y - 2 * rad;
    if (w * h > 400000) return false;
    const ids = new Set(r.ids);
    let m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const gx = ox + x, gy = oy + y;
      if (gx >= x0 && gy >= y0 && gx < x1 && gy < y1 && ids.has(label[gy * width + gx])) m[y * w + x] = 1;
    }
    // Square max/min filter, separable: sliding-window counts along rows, then
    // columns (the margin keeps the shape away from the box border).
    const win = 2 * rad + 1;
    const pass = (src, grow) => {
      const tmp = new Uint8Array(w * h), dst = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        let c = 0;
        for (let x = 0; x < Math.min(rad, w); x++) c += src[y * w + x];
        for (let x = 0; x < w; x++) {
          if (x + rad < w) c += src[y * w + x + rad];
          if (x - rad - 1 >= 0) c -= src[y * w + x - rad - 1];
          tmp[y * w + x] = grow ? (c > 0 ? 1 : 0) : (c === win ? 1 : 0);
        }
      }
      for (let x = 0; x < w; x++) {
        let c = 0;
        for (let y = 0; y < Math.min(rad, h); y++) c += tmp[y * w + x];
        for (let y = 0; y < h; y++) {
          if (y + rad < h) c += tmp[(y + rad) * w + x];
          if (y - rad - 1 >= 0) c -= tmp[(y - rad - 1) * w + x];
          dst[y * w + x] = grow ? (c > 0 ? 1 : 0) : (c === win ? 1 : 0);
        }
      }
      return dst;
    };
    m = pass(pass(m, true), false);
    // Fill holes: whatever the outside cannot reach belongs to the shape.
    const out = new Uint8Array(w * h);
    const st = [];
    const push = (x, y) => { const k = y * w + x; if (!out[k] && !m[k]) { out[k] = 1; st.push(k); } };
    for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
    for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
    while (st.length) {
      const k = st.pop(), x = k % w, y = (k - x) / w;
      if (x > 0) push(x - 1, y); if (x < w - 1) push(x + 1, y);
      if (y > 0) push(x, y - 1); if (y < h - 1) push(x, y + 1);
    }
    let a = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (out[y * w + x]) continue;
      a++; mx += x; my += y; mxx += x * x; myy += y * y; mxy += x * y;
    }
    if (a < 9) return false;
    mx /= a; my /= a;
    const sxx = mxx / a - mx * mx, syy = myy / a - my * my, sxy = mxy / a - mx * my;
    const det = Math.max(1e-6, sxx * syy - sxy * sxy), half = (sxx + syy) / 2;
    const disc = Math.sqrt(Math.max(0, half * half - det));
    const solid = a / (12 * Math.sqrt(det));
    const elong = Math.sqrt((half + disc) / Math.max(1e-6, half - disc));
    return solid >= 0.8 && solid <= 1.25 && elong <= p.maxAspect;
  };

  // Pieces of one patch cut apart by a big letter: their convex hull is the
  // patch. Compact (fills most of its smallest enclosing rectangle, at any
  // angle: a square, a diamond, a disc) and mostly covered by the pieces
  // (the blurred rim and the letter eat the rest). Lines, rings and
  // scribbles cover little of their hull.
  const hullOk = (r) => {
    const h = hullOf(new Set(r.ids), r);
    return !!h && r.area / h.area >= 0.45 && h.fill >= 0.75 && h.aspect <= p.maxAspect;
  };

  const cands = [];
  const dbg = { regions: regions.length, size: 0, frame: 0, shape: 0, ring: 0, island: 0 };
  for (const r of joined.values()) {
    if (r.area < minPx || r.area > maxPx) { dbg.size++; continue; }
    if (r.x <= x0 || r.y <= y0 || r.x + r.w >= x1 || r.y + r.h >= y1) { dbg.frame++; continue; } // cut by the frame
    // The blurred rim (edge pixels inside the box) counts as part of the shape.
    const fill = Math.min(1, (r.area + 2 * (r.w + r.h)) / (r.w * r.h));
    const aspect = Math.max(r.w / r.h, r.h / r.w);
    // Shape at any angle, from the second moments: a filled rectangle (or a
    // tilted square, a diamond) gives area = 12·√det(Σ), a disc a little more;
    // ragged or hollow regions give much less.
    const ax = r.m[0] / r.area, ay = r.m[1] / r.area;
    const boxOk = fill >= p.minFill && aspect <= p.maxAspect;
    if (!boxOk && !tiltOk(r) && !hullOk(r)) { dbg.shape++; continue; }
    // Ring just outside the box: mostly paper, and gives the local white.
    // Swatches on a card sit close together, so walk outward a few pixels from
    // each point of the outline and take the first paper pixel met.
    const reach = Math.max(4, Math.round(Math.min(r.w, r.h) * 0.35));
    const ring = [], bright = [];
    let seen = 0;
    const probe = (x, y, dx, dy) => {
      let inside = false, best = -1, bestL = -1;
      for (let t = 1; t <= reach; t++) {
        const px = x + dx * t, py = y + dy * t;
        if (px < x0 || py < y0 || px >= x1 || py >= y1) break;
        inside = true;
        const i = (py * width + px) * 4;
        if (!isPaper(i)) { if (best >= 0) break; continue; }
        if (best < 0) ring.push(i);
        const l = data[i] + data[i + 1] + data[i + 2];
        if (l > bestL) { bestL = l; best = i; }
      }
      if (best >= 0) bright.push(best);
      if (inside) seen++;
    };
    const stepX = Math.max(1, Math.floor(r.w / 24)), stepY = Math.max(1, Math.floor(r.h / 24));
    for (let x = r.x; x < r.x + r.w; x += stepX) { probe(x, r.y, 0, -1); probe(x, r.y + r.h - 1, 0, 1); }
    for (let y = r.y; y < r.y + r.h; y += stepY) { probe(r.x, y, -1, 0); probe(r.x + r.w - 1, y, 1, 0); }
    // Mostly paper around (a patch at the page edge may touch the table on one side).
    if (!seen || ring.length / seen < 0.6) { dbg.ring++; continue; }
    const white = [0, 1, 2].map((c) => median(ring.map((i) => data[i + c])));
    // A paper island (inside a letter, between drawing lines) is not a swatch.
    const dw = Math.abs(r.mean[0] - white[0]) + Math.abs(r.mean[1] - white[1]) + Math.abs(r.mean[2] - white[2]);
    if (dw < 16) { dbg.island++; continue; }
    // Paper between the grey lines of a drawing: neutral like the paper and
    // lighter than its outline (a swatch is never lighter than the paper round it).
    const pr = r.mean.map((v, c) => v / Math.max(paper[c], 1));
    if (Math.max(...pr) - Math.min(...pr) < 0.05 && lumOf(...r.mean) > lumOf(...white) - 8) { dbg.island++; continue; }
    // For the colour itself, the paper past the blurred rim of the patch: the
    // first light pixel may still be the rim and would wash a dark colour out.
    cands.push({ ...r, fill, cx: ax, cy: ay, white: [0, 1, 2].map((c) => median(bright.map((i) => data[i + c]))) });
  }

  // Typical swatch size on this photo: the size class holding the most area.
  // Printed captions and digits come out as many tiny regions and drop here.
  let keep = cands;
  if (cands.length > 2) {
    const bins = new Map();
    for (const c of cands) {
      const b = Math.round(Math.log2(c.area) * 2);
      bins.set(b, (bins.get(b) || 0) + c.area ** 0.75);
    }
    let best = null, bestScore = -1;
    for (const b of bins.keys()) {
      const s = (bins.get(b - 1) || 0) + bins.get(b) + (bins.get(b + 1) || 0);
      if (s > bestScore) { bestScore = s; best = b; }
    }
    const ref = 2 ** (best / 2);
    keep = cands.filter((c) => c.area >= ref / 5 && c.area <= ref * 8);
    dbg.ref = Math.round(ref);
  }
  dbg.cands = cands.length;

  const swatches = keep.map((r) => {
    // Inner part of the box, pixels of this region only: median colour.
    const ix = Math.round(r.w * 0.15), iy = Math.round(r.h * 0.15);
    const ch = [[], [], []];
    const step = Math.max(1, Math.floor(Math.sqrt((r.w * r.h) / 900)));
    for (let y = r.y + iy; y < r.y + r.h - iy; y += step) {
      for (let x = r.x + ix; x < r.x + r.w - ix; x += step) {
        const k = y * width + x;
        if (!r.ids.includes(label[k])) continue;
        ch[0].push(data[k * 4]); ch[1].push(data[k * 4 + 1]); ch[2].push(data[k * 4 + 2]);
      }
    }
    const raw = ch[0].length >= 4 ? ch.map(median) : r.mean.map((v) => Math.round(v));
    const rgb = raw.map((v, c) => Math.round(Math.min(255, (v / Math.max(r.white[c], 1)) * 255)));
    return { x: r.x, y: r.y, w: r.w, h: r.h, cx: r.cx, cy: r.cy, area: r.area, raw, rgb, white: r.white };
  });
  // Swatch cards are grids: fit the grid and read the cells that were missed
  // (pale colours close to the paper, vivid ones broken by glare).
  const box = { x0, y0, x1, y1 };
  const grid = opts.grid === false ? null : completeGrid(swatches, data, width, box, opts.order || 'rows');
  // Not a card grid: look for rows of equal patches at an even step, at any
  // angle (a legend under the picture, a strip, a photo taken at a slant).
  const lines = grid || opts.grid === false ? null : fitLines(swatches, data, width, box, opts.order || 'rows');
  // A piece inside a patch that was already found is part of it, not a colour of its own.
  const whole = (arr) => arr.filter((s) => !arr.some((t) => t !== s && t.area > s.area * 1.5 &&
    s.cx > t.x && s.cx < t.x + t.w && s.cy > t.y && s.cy < t.y + t.h));
  const result = grid ? grid.swatches : lines ? whole(lines.swatches) : whole(orderSwatches(swatches, opts.order || 'rows'));
  if (grid) dbg.grid = { rows: grid.rows, cols: grid.cols, filled: grid.filled, dropped: grid.dropped };
  if (lines) dbg.lines = { n: lines.count, filled: lines.filled, dropped: lines.dropped };
  const layout = grid ? 'grid' : lines ? 'lines' : 'free';
  return { paper, swatches: result, layout, lines: lines ? lines.count : 0, picture: looksLikePicture(data, width, box, result), dbg };
}

// A coloured picture rather than a card or a legend: much of the photo is in
// colour, and little of that colour lies in the patches that were found.
function looksLikePicture(data, width, b, swatches) {
  const step = Math.max(1, Math.floor(Math.sqrt(((b.x1 - b.x0) * (b.y1 - b.y0)) / 40000)));
  let all = 0, colour = 0, inside = 0;
  for (let y = b.y0; y < b.y1; y += step) {
    for (let x = b.x0; x < b.x1; x += step) {
      all++;
      const i = (y * width + x) * 4;
      if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) < 40) continue;
      colour++;
      if (swatches.some((s) => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h)) inside++;
    }
  }
  return colour > all * 0.08 && inside < colour * 0.45;
}

const med = (arr) => {
  if (!arr.length) return 0;
  const s = Float64Array.from(arr).sort();
  return s[s.length >> 1];
};

// Least squares for y ≈ Σ c_k·f_k(i, j) with a small normal-equation solve.
function fitSurface(pts, val) {
  const basis = (i, j) => [1, j, i, i * j, j * j, i * i];
  const m = 6;
  const A = Array.from({ length: m }, () => new Float64Array(m + 1));
  for (const pt of pts) {
    const f = basis(pt.i, pt.j);
    const v = val(pt);
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) A[a][b] += f[a] * f[b];
      A[a][m] += f[a] * v;
    }
  }
  for (let a = 0; a < m; a++) A[a][a] += 1e-6; // keep it solvable for one row/column
  for (let c = 0; c < m; c++) {
    let piv = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < m; r++) {
      if (r === c || !A[c][c]) continue;
      const k = A[r][c] / A[c][c];
      for (let q = c; q <= m; q++) A[r][q] -= k * A[c][q];
    }
  }
  const coef = A.map((row, a) => (row[a] ? row[m] / row[a] : 0));
  return (i, j) => basis(i, j).reduce((sum, f, k) => sum + f * coef[k], 0);
}

function completeGrid(list, data, width, b, order) {
  if (list.length < 8) return null;
  const mw = med(list.map((s) => s.w)), mh = med(list.map((s) => s.h));
  // Step to the right-hand and lower neighbours.
  const right = [], down = [];
  for (const s of list) {
    let r = null, d = null;
    for (const t of list) {
      const dx = t.cx - s.cx, dy = t.cy - s.cy;
      if (dx > mw * 0.5 && Math.abs(dy) < mh * 0.5 && dx < mw * 2.2 && (!r || dx < r[0])) r = [dx, dy];
      if (dy > mh * 0.5 && Math.abs(dx) < mw * 0.5 && dy < mh * 4 && (!d || dy < d[1])) d = [dx, dy];
    }
    if (r) right.push(r);
    if (d) down.push(d);
  }
  if (right.length < 4 || down.length < 4) return null;
  // Use the shortest common steps (neighbours with a gap give double steps).
  const minR = med(right.map((v) => v[0]).sort((a, c) => a - c).slice(0, Math.ceil(right.length / 2)));
  const minD = med(down.map((v) => v[1]).sort((a, c) => a - c).slice(0, Math.ceil(down.length / 2)));
  const R = right.filter((v) => v[0] < minR * 1.4), D = down.filter((v) => v[1] < minD * 1.4);
  const U = [med(R.map((v) => v[0])), med(R.map((v) => v[1]))];
  const V = [med(D.map((v) => v[0])), med(D.map((v) => v[1]))];
  const det = U[0] * V[1] - U[1] * V[0];
  if (Math.abs(det) < 1) return null;
  const o = [...list].sort((a, c) => a.cy + a.cx - (c.cy + c.cx))[0];
  const cell = (s) => {
    const px = s.cx - o.cx, py = s.cy - o.cy;
    return { j: (px * V[1] - py * V[0]) / det, i: (U[0] * py - U[1] * px) / det };
  };
  // Grid coordinates of every swatch; refine with a smooth surface (tilt, perspective).
  let pts = list.map((s) => {
    const c = cell(s);
    return { s, i: Math.round(c.i), j: Math.round(c.j), ok: Math.abs(c.i - Math.round(c.i)) < 0.3 && Math.abs(c.j - Math.round(c.j)) < 0.3 };
  });
  let inl = pts.filter((pt) => pt.ok && pt.s.w < mw * 1.6 && pt.s.h < mh * 1.6);
  if (inl.length < Math.max(8, list.length * 0.6)) return null;
  let fx = fitSurface(inl, (pt) => pt.s.cx), fy = fitSurface(inl, (pt) => pt.s.cy);
  // Second pass: re-assign with the fitted surface, drop what does not sit on it.
  inl = inl.filter((pt) => Math.hypot(fx(pt.i, pt.j) - pt.s.cx, fy(pt.i, pt.j) - pt.s.cy) < Math.min(mw, mh) * 0.35);
  if (inl.length < 8) return null;
  // One solid block of rows and columns: cells far off it (a thumbnail of
  // the same card elsewhere on the screen, a stray blob) do not belong.
  const block = (vals) => {
    const u = [...new Set(vals)].sort((p, q) => p - q);
    let lo = u[0], bestLo = u[0], bestHi = u[0], cnt = 0, bestCnt = 0, prev = u[0];
    for (const v of u) {
      if (v - prev > 2) { lo = v; cnt = 0; }
      cnt += vals.filter((x) => x === v).length;
      if (cnt > bestCnt) { bestCnt = cnt; bestLo = lo; bestHi = v; }
      prev = v;
    }
    return [bestLo, bestHi];
  };
  const [bi0, bi1] = block(inl.map((pt) => pt.i)), [bj0, bj1] = block(inl.map((pt) => pt.j));
  inl = inl.filter((pt) => pt.i >= bi0 && pt.i <= bi1 && pt.j >= bj0 && pt.j <= bj1);
  if (inl.length < 8) return null;
  fx = fitSurface(inl, (pt) => pt.s.cx);
  fy = fitSurface(inl, (pt) => pt.s.cy);
  const key = (i, j) => `${i},${j}`;
  const taken = new Map();
  for (const pt of inl) if (!taken.has(key(pt.i, pt.j))) taken.set(key(pt.i, pt.j), pt.s);
  const is = inl.map((pt) => pt.i), js = inl.map((pt) => pt.j);
  const iMin = Math.min(...is), iMax = Math.max(...is), jMin = Math.min(...js), jMax = Math.max(...js);
  const rows = iMax - iMin + 1, cols = jMax - jMin + 1;
  if (rows * cols > list.length * 3 + 20) return null;

  const out = [];
  let filled = 0;
  // The last row of a card may be partial: fill it only up to the swatches
  // that were found, not out to the full width.
  const span = (row) => {
    const r = inl.filter((pt) => pt.i === row).map((pt) => pt.j);
    return r.length ? [Math.min(...r), Math.max(...r)] : [jMin, jMax];
  };
  const spanLast = span(iMax);
  for (let i = iMin; i <= iMax; i++) {
    for (let j = jMin; j <= jMax; j++) {
      const have = taken.get(key(i, j));
      if (have) { out.push({ ...have, i, j }); continue; }
      const cx = fx(i, j), cy = fy(i, j);
      const hw = mw * 0.25, hh = mh * 0.25;
      if (cx - mw / 2 < b.x0 || cy - mh / 2 < b.y0 || cx + mw / 2 >= b.x1 || cy + mh / 2 >= b.y1) continue;
      const ch = [[], [], []];
      for (let y = Math.round(cy - hh); y <= Math.round(cy + hh); y++) {
        for (let x = Math.round(cx - hw); x <= Math.round(cx + hw); x++) {
          const k = (y * width + x) * 4;
          ch[0].push(data[k]); ch[1].push(data[k + 1]); ch[2].push(data[k + 2]);
        }
      }
      if (ch[0].length < 4) continue;
      const raw = ch.map(med);
      // Uniform patch only (not text or a drawing).
      const spread = ch.reduce((sum, c, n) => sum + med(c.map((v) => Math.abs(v - raw[n]))), 0);
      if (spread > 18) continue;
      // Local white from the gaps right around this cell (shade varies across
      // the sheet); an empty cell is just paper and drops out here.
      const gx = Math.hypot(U[0], U[1]) / 2, gy = Math.hypot(V[0], V[1]) / 2;
      const gaps = [];
      const take = (x, y) => {
        x = Math.round(x); y = Math.round(y);
        if (x < b.x0 || y < b.y0 || x >= b.x1 || y >= b.y1) return;
        const k = (y * width + x) * 4;
        const r = data[k], g = data[k + 1], bl = data[k + 2];
        if (Math.max(r, g, bl) - Math.min(r, g, bl) < 34) gaps.push(k);
      };
      for (let t = -0.35; t <= 0.35; t += 0.1) {
        take(cx - gx, cy + t * mh); take(cx + gx, cy + t * mh);
        take(cx + t * mw, cy - mh / 2 - 1); take(cx + t * mw, cy + mh / 2 + 1);
      }
      // Brightest half of the gap samples: skips printed captions in the gaps.
      gaps.sort((p, q) => data[q] + data[q + 1] + data[q + 2] - (data[p] + data[p + 1] + data[p + 2]));
      const top = gaps.slice(0, Math.max(1, Math.ceil(gaps.length / 2)));
      let white;
      if (gaps.length >= 4) white = [0, 1, 2].map((c) => med(top.map((k) => data[k + c])));
      else {
        let near = null, nd = Infinity;
        for (const pt of inl) {
          const d = Math.abs(pt.i - i) + Math.abs(pt.j - j);
          if (d < nd) { nd = d; near = pt.s; }
        }
        white = near.white;
      }
      // Paper in shade is only darker, evenly in all channels; a pale swatch
      // has its own tint, a grey one is clearly darker.
      const ratio = raw.map((v, c) => v / Math.max(white[c], 1));
      const tint = Math.max(...ratio) - Math.min(...ratio);
      const dark = 1 - (ratio[0] + ratio[1] + ratio[2]) / 3;
      // A dense card has no holes inside: a near-white cell there is a white
      // or pale grey marker. Past the end of the last row, only clear colours.
      const pastEnd = rows > 2 && i === iMax && j > spanLast[1];
      const dense = inl.length >= (rows > 2 ? rows - 1 : rows) * cols * 0.6;
      if (pastEnd ? tint < 0.06 && dark < 0.15 : !dense && tint < 0.03 && dark < 0.07) continue;
      const rgb = ratio.map((v) => Math.round(Math.min(255, v * 255)));
      out.push({ x: Math.round(cx - mw / 2), y: Math.round(cy - mh / 2), w: Math.round(mw), h: Math.round(mh), cx, cy, area: mw * mh, raw, rgb, white, i, j, filled: true });
      filled++;
    }
  }
  out.sort((a, c) => (order === 'columns' ? a.j - c.j || a.i - c.i : a.i - c.i || a.j - c.j));
  return { swatches: out, rows, cols, filled, dropped: list.length - inl.length };
}

// Rows of patches at any angle, also bent by perspective or a curved page.
// From each pair of close similar patches the row is traced patch by patch:
// the next one is expected one local step further (two or three steps when
// some are missing). The longest chain wins, then the next among the rest (a
// legend in two rows). Patches on no chain are noise (paper between drawing
// lines, shadows) and drop out; gaps inside a chain are read where predicted.
function fitLines(list, data, width, b, order) {
  const n = list.length;
  if (n < 4) return null;
  const size = list.map((s) => Math.sqrt(s.area));
  const contrast = (s) => Math.abs(255 - s.rgb[0]) + Math.abs(255 - s.rgb[1]) + Math.abs(255 - s.rgb[2]);
  const dist = (i, k) => Math.hypot(list[i].cx - list[k].cx, list[i].cy - list[k].cy);
  const similar = (i, k) => Math.max(size[i], size[k]) / Math.min(size[i], size[k]) < 1.5;
  // Seeds: each patch with its three nearest similar neighbours.
  const seeds = [];
  for (let a = 0; a < n; a++) {
    const near = [];
    for (let c = 0; c < n; c++) {
      if (c === a || !similar(a, c)) continue;
      const d = dist(a, c), sz = (size[a] + size[c]) / 2;
      if (d >= sz * 1.05 && d <= sz * 3) near.push([d, c]);
    }
    near.sort((p, q) => p[0] - q[0]);
    for (const [, c] of near.slice(0, 3)) if (a < c) seeds.push([a, c]);
  }
  const used = new Uint8Array(n);
  // Extend a chain at its end; gaps[k] = patches missing before chain[k].
  const grow = (chain, gaps, inChain) => {
    for (;;) {
      const P = list[chain[chain.length - 1]], Q = list[chain[chain.length - 2]];
      const step = gaps[gaps.length - 1] + 1;
      const vx = (P.cx - Q.cx) / step, vy = (P.cy - Q.cy) / step, len = Math.hypot(vx, vy);
      let hit = -1, miss = 0;
      for (let m = 1; m <= 3 && hit < 0; m++) {
        const px = P.cx + vx * m, py = P.cy + vy * m;
        let bd = len * 0.38;
        for (let k = 0; k < n; k++) {
          if (used[k] || inChain.has(k) || !similar(chain[chain.length - 1], k)) continue;
          const d = Math.hypot(list[k].cx - px, list[k].cy - py);
          if (d < bd) { bd = d; hit = k; miss = m - 1; }
        }
      }
      if (hit < 0) return;
      chain.push(hit); gaps.push(miss); inChain.add(hit);
    }
  };
  const lines = [];
  for (let round = 0; round < 8; round++) {
    let best = null;
    for (const [a, c] of seeds) {
      if (used[a] || used[c]) continue;
      const inChain = new Set([a, c]);
      const fwd = [a, c], fg = [0, 0];
      grow(fwd, fg, inChain);
      const back = [c, a], bg = [0, 0];
      grow(back, bg, inChain);
      // back = [c, a, x1, x2…] → whole chain x2, x1, a, c, …fwd
      const chain = back.slice(2).reverse().concat(fwd);
      // Missing patches before each one of the chain (the reversed part shifts by one).
      const g2 = new Array(chain.length).fill(0);
      const tail = bg.slice(2); // gaps before back[2..] in back order
      for (let k = 0; k < tail.length; k++) g2[tail.length - 1 - k + 1] = tail[k];
      for (let k = 1; k < fg.length; k++) g2[tail.length + k] = fg[k];
      if (chain.length < 4) continue;
      if (!best || chain.length > best.chain.length) best = { chain, gaps: g2 };
    }
    if (!best) break;
    best.chain.forEach((k) => { used[k] = 1; });
    // A row of real colours stands out from the paper; a row of shadows does not.
    if (median(best.chain.map((k) => contrast(list[k]))) < 60) continue;
    lines.push(best);
  }
  if (!lines.length) return null;

  let filled = 0;
  const out = [];
  for (const L of lines) {
    let chain = L.chain, gaps = L.gaps;
    // Reading direction: left to right, or top to bottom for an upright column.
    const F = list[chain[0]], E = list[chain[chain.length - 1]];
    const ux = E.cx - F.cx, uy = E.cy - F.cy, ul = Math.hypot(ux, uy) || 1;
    if (Math.abs(ux / ul) >= 0.35 ? ux < 0 : uy < 0) {
      chain = [...chain].reverse();
      gaps = [0, ...[...gaps].slice(1).reverse()];
    }
    const mw = med(chain.map((k) => list[k].w)), mh = med(chain.map((k) => list[k].h));
    const row = [];
    for (let k = 0; k < chain.length; k++) {
      const B = list[chain[k]], miss = gaps[k];
      if (k > 0 && miss > 0) {
        const A = list[chain[k - 1]];
        const sz = (Math.sqrt(A.area) + Math.sqrt(B.area)) / 2;
        for (let q = 1; q <= miss; q++) {
          const f = q / (miss + 1);
          const cx = A.cx + (B.cx - A.cx) * f, cy = A.cy + (B.cy - A.cy) * f;
          const half = Math.max(2, Math.round(sz * 0.28));
          const ch = [[], [], []];
          for (let y = Math.round(cy - half); y <= Math.round(cy + half); y++) {
            for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) {
              if (x < b.x0 || y < b.y0 || x >= b.x1 || y >= b.y1) continue;
              const i = (y * width + x) * 4;
              ch[0].push(data[i]); ch[1].push(data[i + 1]); ch[2].push(data[i + 2]);
            }
          }
          if (ch[0].length < 9) continue;
          // The big light letter printed in the middle is left out (pixels
          // close to the paper); what remains must be most of the box and
          // mostly one colour: a piece of drawing (paper and lines) is not.
          const white = [0, 1, 2].map((c) => (A.white[c] + B.white[c]) / 2);
          const keep = [];
          for (let i = 0; i < ch[0].length; i++) {
            if (Math.abs(ch[0][i] - white[0]) + Math.abs(ch[1][i] - white[1]) + Math.abs(ch[2][i] - white[2]) > 45) keep.push(i);
          }
          if (keep.length < ch[0].length * 0.4) continue;
          const raw = ch.map((v) => med(keep.map((i) => v[i])));
          let close = 0;
          for (const i of keep) {
            if (Math.abs(ch[0][i] - raw[0]) + Math.abs(ch[1][i] - raw[1]) + Math.abs(ch[2][i] - raw[2]) < 40) close++;
          }
          if (close < keep.length * 0.6) continue;
          const ratio = raw.map((v, c) => v / Math.max(white[c], 1));
          const tint = Math.max(...ratio) - Math.min(...ratio), dark = 1 - (ratio[0] + ratio[1] + ratio[2]) / 3;
          if (tint < 0.06 && dark < 0.12) continue; // only paper there
          const rgb = ratio.map((v) => Math.round(Math.min(255, v * 255)));
          const bw = Math.round(sz * (mw / Math.max(1, Math.sqrt(mw * mh)))), bh = Math.round(sz * (mh / Math.max(1, Math.sqrt(mw * mh))));
          row.push({ x: Math.round(cx - bw / 2), y: Math.round(cy - bh / 2), w: bw, h: bh, cx, cy, area: sz * sz, raw, rgb, white, filled: true });
          filled++;
        }
      }
      row.push(B);
    }
    out.push({ row, key: order === 'columns' ? med(row.map((s) => s.cx)) : med(row.map((s) => s.cy)) });
  }
  out.sort((p, q) => p.key - q.key);
  return { swatches: out.flatMap((r) => r.row), count: lines.length, filled, dropped: n - lines.reduce((sum, L) => sum + L.chain.length, 0) };
}

function median(arr) {
  if (!arr.length) return 0;
  const s = Float64Array.from(arr).sort();
  return s[s.length >> 1];
}

// Reading order: rows top-to-bottom then left-to-right, or columns.
// Rows are traced neighbour by neighbour, so a slightly tilted photo of a big
// grid still reads row by row.
export function orderSwatches(list, order = 'rows') {
  if (!list.length) return list;
  const cols = order === 'columns';
  const along = (s) => (cols ? s.cy : s.cx);
  const across = (s) => (cols ? s.cx : s.cy);
  const size = (s) => (cols ? s.w : s.h);
  const next = new Map();
  const prev = new Map();
  // Link each swatch to its nearest neighbour further along the line, closest
  // pairs first, each swatch linked at most once in each direction.
  const pairs = [];
  for (const a of list) {
    for (const b of list) {
      const d = along(b) - along(a);
      if (d <= 0) continue;
      const off = Math.abs(across(b) - across(a));
      if (off > Math.min(size(a), size(b)) * 0.55) continue;
      pairs.push([d + off * 2, a, b]);
    }
  }
  pairs.sort((m, n) => m[0] - n[0]);
  for (const [, a, b] of pairs) {
    if (next.has(a) || prev.has(b)) continue;
    next.set(a, b);
    prev.set(b, a);
  }
  const lines = [];
  for (const s of list) {
    if (prev.has(s)) continue;
    const items = [];
    for (let c = s; c; c = next.get(c)) items.push(c);
    lines.push({ pos: items.reduce((sum, it) => sum + across(it), 0) / items.length, start: along(items[0]), items });
  }
  lines.sort((m, n) => m.pos - n.pos || m.start - n.start);
  return lines.flatMap((l) => l.items);
}

// ---------- Palette of a coloured picture (no numbers) ----------
// Groups the picture's flat colour areas (k-means in Lab) into the colours it
// is painted with. Outlines, captions and blurry edges are left out because
// only pixels that match their neighbours count; plain paper is left out too.
// Returns { paper, colors: [{raw, rgb, share, x, y}] }, biggest areas first.

function toLab([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function extractPalette(data, width, height, opts = {}) {
  const { x0, y0, x1, y1 } = bounds(width, height, opts.rect);
  const paper = opts.paper || estimatePaper(data, width, height, opts.rect);
  const k = Math.max(2, Math.min(32, opts.count || 14));
  const area = (x1 - x0) * (y1 - y0);
  const step = Math.max(1, Math.floor(Math.sqrt(area / 50000)));
  const pts = [];
  const paperLum = lumOf(...paper);
  const at = (x, y) => (y * width + x) * 4;
  for (let y = y0 + 2; y < y1 - 2; y += step) {
    for (let x = x0 + 2; x < x1 - 2; x += step) {
      const i = at(x, y);
      const r = data[i], g = data[i + 1], b = data[i + 2];
      let flat = true;
      for (const j of [at(x + 2, y), at(x - 2, y), at(x, y + 2), at(x, y - 2)]) {
        if (Math.abs(data[j] - r) + Math.abs(data[j + 1] - g) + Math.abs(data[j + 2] - b) > 30) { flat = false; break; }
      }
      if (!flat) continue;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = lumOf(r, g, b);
      if (chroma < 30 && lum > paperLum * 0.86) continue; // paper
      if (chroma < 16 && lum > paperLum * 0.66) continue; // paper in shade
      if (chroma < 12 && lum < paperLum * 0.3) continue; // black outlines of the drawing
      const wb = [r, g, b].map((v, c) => Math.min(255, (v / Math.max(paper[c], 1)) * 255));
      pts.push({ x, y, raw: [r, g, b], wb, lab: toLab(wb) });
    }
  }
  if (pts.length < k) return { paper, colors: [] };

  // k-means++ with a fixed seed, so the same photo always gives the same colours.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const cents = [pts[Math.floor(rand() * pts.length)].lab.slice()];
  const dist = new Float64Array(pts.length).fill(Infinity);
  while (cents.length < k) {
    let sum = 0;
    pts.forEach((p, n) => { dist[n] = Math.min(dist[n], d2(p.lab, cents[cents.length - 1])); sum += dist[n]; });
    let t = rand() * sum, n = 0;
    while (n < pts.length - 1 && (t -= dist[n]) > 0) n++;
    cents.push(pts[n].lab.slice());
  }
  const assign = new Int32Array(pts.length);
  for (let it = 0; it < 14; it++) {
    pts.forEach((p, n) => {
      let best = 0, bd = Infinity;
      cents.forEach((c, m) => { const d = d2(p.lab, c); if (d < bd) { bd = d; best = m; } });
      assign[n] = best;
    });
    const acc = cents.map(() => [0, 0, 0, 0]);
    pts.forEach((p, n) => { const a = acc[assign[n]]; a[0] += p.lab[0]; a[1] += p.lab[1]; a[2] += p.lab[2]; a[3]++; });
    acc.forEach((a, m) => { if (a[3]) cents[m] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
  }
  // Clusters with their members; merge near-identical shades (ΔE < 7).
  let groups = cents.map((c, m) => ({ lab: c, members: [] }));
  pts.forEach((p, n) => groups[assign[n]].members.push(p));
  groups = groups.filter((g) => g.members.length);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        if (Math.sqrt(d2(groups[a].lab, groups[b].lab)) < (opts.merge ?? 5)) {
          const A = groups[a], B = groups[b], na = A.members.length, nb = B.members.length;
          A.lab = A.lab.map((v, c) => (v * na + B.lab[c] * nb) / (na + nb));
          A.members.push(...B.members);
          groups.splice(b, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  const minShare = opts.minShare ?? 0.008;
  const colors = groups
    .map((g) => {
      const raw = [0, 1, 2].map((c) => median(g.members.map((p) => p.raw[c])));
      const rgb = [0, 1, 2].map((c) => Math.round(median(g.members.map((p) => p.wb[c]))));
      // A spot that shows this colour: the member closest to its centre.
      let rep = g.members[0], rd = Infinity;
      for (const p of g.members) { const d = d2(p.lab, g.lab); if (d < rd) { rd = d; rep = p; } }
      return { raw, rgb, share: g.members.length / pts.length, x: rep.x, y: rep.y };
    })
    .filter((c) => c.share >= minShare)
    // Dark neutral with a small share = the drawing's outlines, not a fill.
    .filter((c) => !(lumOf(...c.rgb) < 70 && Math.max(...c.rgb) - Math.min(...c.rgb) < 14 && c.share < 0.08))
    .sort((a, b) => b.share - a.share);
  return { paper, colors };
}
