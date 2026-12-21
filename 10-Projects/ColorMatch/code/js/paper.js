// Approximate model of how a marker looks once it is on paper.
//
// Screen / catalogue colours (hex codes, cap colours) are "nominal": on real
// paper transparent ink is lighter, slightly duller and tinted by the paper.
// We model ink as a filter over the paper in linear light:
//   onPaper = paper * T^layers,   T = lerp(1, inkColour, density)
// Opaque media (gel, acrylic) instead cover the paper: lerp(paper, ink, cover).
// Colours sampled from a real swatch on paper ("swatch" source) are already
// "on paper" — for them T is derived back as swatch / paper.

import { hexToRgb, rgbToHex } from './color.js';

export const MEDIA = {
  acrylic: { label: 'Акрилові фломастери (GuangNa тощо)', short: 'Акрилові', cover: 0.92, transparent: false },
  alcohol: { label: 'Спиртові маркери', short: 'Спиртові', density: 0.82, transparent: true },
  water: { label: 'Акварельні маркери', short: 'Акварельні', density: 0.72, transparent: true },
  pencil: { label: 'Кольорові олівці', short: 'Олівці', density: 0.75, transparent: true, coverage: 0.82 },
  gel: { label: 'Гелеві ручки (непрозорі)', short: 'Гелеві', cover: 0.9, transparent: false },
};

export const PAPERS = {
  white: { label: 'Білий', hex: '#f8f7f3' },
  ivory: { label: 'Слонова кістка', hex: '#f4efe2' },
  cream: { label: 'Кремовий', hex: '#efe4cc' },
};

export function defaultSettings() {
  return { paper: PAPERS.white.hex, medium: 'acrylic', combos: true };
}

const toLin = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLin = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const lin = (hex) => hexToRgb(hex).map(toLin);
const hexFromLin = (l) => rgbToHex(l.map((c) => fromLin(Math.max(0, Math.min(1, c)))));
const lerp = (a, b, t) => a + (b - a) * t;

// Per-channel transmittance of one layer of a marker.
export function transmittance(marker, settings) {
  const paper = lin(settings.paper);
  const ink = lin(marker.hex);
  if (marker.source === 'swatch') {
    // The swatch already shows ink over (roughly) this paper.
    return ink.map((c, i) => Math.min(1, c / Math.max(paper[i], 1e-4)));
  }
  const m = MEDIA[settings.medium] || MEDIA.alcohol;
  return ink.map((c) => lerp(1, c, m.density ?? 0.8));
}

// Colour on paper for a recipe: one marker in N layers, or two markers layered.
export function onPaper(markers, settings, layers = 1) {
  const m = MEDIA[settings.medium] || MEDIA.alcohol;
  const paper = lin(settings.paper);
  if (!m.transparent) {
    // Opaque media: the top marker mostly hides what is under it.
    const top = markers[markers.length - 1];
    const ink = lin(top.hex);
    const cover = top.source === 'swatch' ? 1 : Math.min(0.98, m.cover + 0.05 * (layers - 1));
    return hexFromLin(paper.map((p, i) => lerp(p, ink[i], cover)));
  }
  let filt = [1, 1, 1];
  for (const mk of markers) {
    const t = transmittance(mk, settings);
    for (let k = 0; k < layers; k++) filt = filt.map((f, i) => f * t[i]);
  }
  let out = paper.map((p, i) => p * filt[i]);
  if (m.coverage && !markers.every((mk) => mk.source === 'swatch')) {
    // Pencils leave paper grain uncovered.
    out = out.map((c, i) => lerp(paper[i], c, m.coverage));
  }
  return hexFromLin(out);
}

// Correct a colour sampled from a photo using a tapped "white paper" reference,
// so that the white in the photo becomes the chosen paper colour.
export function whiteBalance(rgb, whiteRgb, paperHex) {
  const paper = lin(paperHex);
  return rgbToHex(
    rgb.map((v, i) => {
      const w = Math.max(toLin(whiteRgb[i]), 1e-4);
      return fromLin(Math.min(1, (toLin(v) / w) * paper[i]));
    })
  );
}
