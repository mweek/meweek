import { hexToLab, ciede2000, matchQuality } from './color.js';
import { MEDIA, onPaper } from './paper.js';

// A recipe is how to get a colour on paper:
//   "1:<id>"        one layer of a marker
//   "2:<id>"        two layers of the same marker (darker, richer)
//   "m:<idA>+<idB>" marker A first, marker B layered on top
// Simpler recipes win unless a harder one is clearly closer.
const PENALTY = { 1: 0, 2: 1.2, m: 2.5 };

export function recipeKey(kind, markers) {
  return kind === 'm' ? `m:${markers[0].id}+${markers[1].id}` : `${kind}:${markers[0].id}`;
}

export function parseRecipe(key) {
  const m = /^(1|2|m):(.+)$/.exec(key || '');
  if (!m) return null;
  return { kind: m[1], ids: m[1] === 'm' ? m[2].split('+') : [m[2]] };
}

const lab76 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function createMatcher(markers, settings) {
  const medium = MEDIA[settings.medium] || MEDIA.alcohol;
  const layering = medium.transparent && settings.combos !== false;
  const byId = new Map(markers.map((m) => [m.id, m]));
  const candCache = new Map();

  function candidate(kind, ms) {
    const key = recipeKey(kind, ms);
    let c = candCache.get(key);
    if (!c) {
      const hex = kind === 'm' ? onPaper(ms, settings, 1) : onPaper(ms, settings, kind === '2' ? 2 : 1);
      c = { key, kind, markers: ms, hex, lab: hexToLab(hex) };
      candCache.set(key, c);
    }
    return c;
  }

  const singles = markers.map((m) => candidate('1', [m]));
  const doubles = layering ? markers.map((m) => candidate('2', [m])) : [];
  const score = (lab) => (c) => {
    const dE = ciede2000(lab, c.lab);
    return { ...c, dE, rank: dE + PENALTY[c.kind], quality: matchQuality(dE) };
  };

  // Lighter marker goes down first — the usual way to layer alcohol markers.
  const orderPair = (a, b) => (hexToLab(a.hex)[0] >= hexToLab(b.hex)[0] ? [a, b] : [b, a]);

  const results = new Map();
  function match(targetHex) {
    if (results.has(targetHex)) return results.get(targetHex);
    const lab = hexToLab(targetHex);
    const ranked = [...singles, ...doubles].map(score(lab)).sort((a, b) => a.rank - b.rank);
    let mixes = [];
    if (layering && markers.length > 1) {
      // Only try pairs among markers reasonably close to the target.
      const near = singles
        .map((c) => ({ c, d: lab76(lab, c.lab) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 24)
        .map((x) => x.c.markers[0]);
      for (let i = 0; i < near.length; i++)
        for (let j = i + 1; j < near.length; j++) mixes.push(candidate('m', orderPair(near[i], near[j])));
      mixes = mixes.map(score(lab)).sort((a, b) => a.rank - b.rank).slice(0, 3);
    }
    const all = [...ranked, ...mixes].sort((a, b) => a.rank - b.rank);
    const out = { best: all[0] || null, ranked, mixes, lab };
    results.set(targetHex, out);
    return out;
  }

  // Which recipe to use for a legend item: a valid pinned one, else the best.
  function resolve(item) {
    const m = match(item.hex);
    let chosen = m.best;
    let pinned = false;
    const r = parseRecipe(item.pick);
    if (r && r.ids.every((id) => byId.has(id))) {
      const ms = r.ids.map((id) => byId.get(id));
      if (r.kind !== '2' || layering) {
        chosen = score(m.lab)(candidate(r.kind, ms));
        pinned = true;
      }
    }
    // Options to show: top singles/doubles, the best mix, and the chosen one.
    const options = [];
    const add = (c) => c && !options.some((o) => o.key === c.key) && options.push(c);
    add(chosen);
    m.ranked.slice(0, 3).forEach(add);
    add(m.ranked.find((c) => c.kind === '2'));
    add(m.mixes[0]);
    options.sort((a, b) => a.rank - b.rank);
    return { chosen, pinned, options };
  }

  return { match, resolve };
}

// Average colour of a square area of RGBA pixel data (reduces camera noise).
export function averageColor(data, width, height, cx, cy, radius = 3) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) {
      const i = (y * width + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  }
  if (n === 0) return [0, 0, 0];
  return [r / n, g / n, b / n];
}
