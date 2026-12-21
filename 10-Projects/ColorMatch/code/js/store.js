import { normalizeHex } from './color.js';

const KEY = 'colormatch:v1';
export const SCHEMA_VERSION = 1;

export function emptyState() {
  return { version: SCHEMA_VERSION, markers: [], books: [], activeBookId: null };
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

const str = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Validate and clean untrusted data (from localStorage or an imported file).
export function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Файл не схожий на резервну копію ColorMatch');
  const markers = (Array.isArray(raw.markers) ? raw.markers : [])
    .map((m) => ({ id: str(m?.id, 40) || uid(), code: str(m?.code, 20), name: str(m?.name), hex: normalizeHex(m?.hex) }))
    .filter((m) => m.hex);
  const markerIds = new Set(markers.map((m) => m.id));
  const books = (Array.isArray(raw.books) ? raw.books : []).map((b) => ({
    id: str(b?.id, 40) || uid(),
    title: str(b?.title) || 'Без назви',
    items: (Array.isArray(b?.items) ? b.items : [])
      .map((it) => ({
        id: str(it?.id, 40) || uid(),
        number: str(String(it?.number ?? ''), 12),
        hex: normalizeHex(it?.hex),
        markerId: markerIds.has(it?.markerId) ? it.markerId : null,
        done: it?.done === true,
      }))
      .filter((it) => it.hex && it.number),
  }));
  const activeBookId = books.some((b) => b.id === raw.activeBookId) ? raw.activeBookId : books[0]?.id ?? null;
  return { version: SCHEMA_VERSION, markers, books, activeBookId };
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
