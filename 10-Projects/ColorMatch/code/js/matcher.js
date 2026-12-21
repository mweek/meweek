import { deltaE, matchQuality } from './color.js';

// Sort the user's markers by perceptual distance to the target colour.
export function rankMarkers(targetHex, markers) {
  return markers
    .map((marker) => {
      const dE = deltaE(targetHex, marker.hex);
      return { marker, dE, quality: matchQuality(dE) };
    })
    .sort((a, b) => a.dE - b.dE);
}

// Resolve which marker to use for a legend item: a pinned override wins,
// otherwise the closest marker. Returns null when the set is empty.
export function resolveItem(item, markers) {
  const ranked = rankMarkers(item.hex, markers);
  if (ranked.length === 0) return { chosen: null, ranked, pinned: false };
  const pinned = item.markerId ? ranked.find((r) => r.marker.id === item.markerId) : null;
  return { chosen: pinned || ranked[0], ranked, pinned: Boolean(pinned) };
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
