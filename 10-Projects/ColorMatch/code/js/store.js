import { normalizeHex } from './color.js';
import { MEDIA, defaultSettings } from './paper.js';
import { parseRecipe } from './matcher.js';

const KEY = 'colormatch:v1'; // key kept across schema versions so saved data still loads
export const SCHEMA_VERSION = 2;

export function emptyState() {
  return { version: SCHEMA_VERSION, settings: defaultSettings(), markers: [], books: [], activeBookId: null };
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const str = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ID_RE = /^[a-z0-9_-]{1,40}$/i;
const id = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : uid());

// Validate and clean untrusted data (from storage or an imported file).
// Also migrates schema v1 (item.markerId) to v2 (item.pick recipe).
export function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Файл не схожий на резервну копію ColorMatch');
  const def = defaultSettings();
  const s = raw.settings || {};
  const settings = {
    paper: normalizeHex(s.paper) || def.paper,
    medium: Object.hasOwn(MEDIA, s.medium) ? s.medium : def.medium,
    combos: s.combos !== false,
    setup: s.setup === true,
  };
  const markers = (Array.isArray(raw.markers) ? raw.markers : [])
    .map((m) => ({
      id: id(m?.id),
      code: str(m?.code, 20),
      name: str(m?.name),
      hex: normalizeHex(m?.hex),
      source: m?.source === 'swatch' ? 'swatch' : 'nominal',
    }))
    .filter((m) => m.hex);
  const markerIds = new Set(markers.map((m) => m.id));
  const validPick = (p) => {
    const r = parseRecipe(p);
    return r && r.ids.every((i) => markerIds.has(i)) ? p : null;
  };
  const books = (Array.isArray(raw.books) ? raw.books : []).map((b) => ({
    id: id(b?.id),
    title: str(b?.title) || 'Без назви',
    kind: b?.kind === 'palette' ? 'palette' : 'numbers',
    pages: (Array.isArray(b?.pages) ? b.pages : [])
      .filter((p) => typeof p?.imageId === 'string' && ID_RE.test(p.imageId))
      .map((p) => ({ id: id(p.id), imageId: p.imageId, title: str(p.title, 40) })),
    items: (Array.isArray(b?.items) ? b.items : [])
      .map((it) => ({
        id: id(it?.id),
        number: str(String(it?.number ?? ''), 12),
        hex: normalizeHex(it?.hex),
        pick: validPick(it?.pick) || (markerIds.has(it?.markerId) ? `1:${it.markerId}` : null),
        done: it?.done === true,
      }))
      .filter((it) => it.hex && it.number),
  }));
  const activeBookId = books.some((b) => b.id === raw.activeBookId) ? raw.activeBookId : books[0]?.id ?? null;
  return { version: SCHEMA_VERSION, settings, markers, books, activeBookId };
}

export function loadState(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(KEY);
    return raw ? sanitizeState(JSON.parse(raw)) : emptyState();
  } catch {
    return emptyState();
  }
}

export function saveState(state, storage = globalThis.localStorage) {
  storage?.setItem(KEY, JSON.stringify(state));
}

// Natural sort for legend numbers: "2" < "10", "3a" after "3".
export function compareNumbers(a, b) {
  return a.localeCompare(b, 'uk', { numeric: true, sensitivity: 'base' });
}

export function nextNumber(items) {
  const nums = items.map((i) => parseInt(i.number, 10)).filter((n) => !Number.isNaN(n));
  return String(nums.length ? Math.max(...nums) + 1 : 1);
}
