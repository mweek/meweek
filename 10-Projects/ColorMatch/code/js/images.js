// Page photos live in IndexedDB (too big for localStorage).
// If IndexedDB is unavailable (some private / sandboxed views), photos are kept
// in memory for this visit only and `persistent` is false.

const DB = 'colormatch-images';
const STORE = 'images';
const memory = new Map();
let dbPromise = null;
export let persistent = false;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => { persistent = true; resolve(req.result); };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });
}

export async function initImages() {
  await open();
  return persistent;
}

export async function putImage(id, blob) {
  const db = await open();
  if (!db) return void memory.set(id, blob);
  try {
    await tx(db, 'readwrite', (s) => s.put(blob, id));
  } catch {
    memory.set(id, blob);
  }
}

export async function getImage(id) {
  if (memory.has(id)) return memory.get(id);
  const db = await open();
  if (!db) return null;
  try {
    return (await tx(db, 'readonly', (s) => s.get(id))) || null;
  } catch {
    return null;
  }
}

export async function deleteImage(id) {
  memory.delete(id);
  const db = await open();
  if (db) await tx(db, 'readwrite', (s) => s.delete(id)).catch(() => {});
}

// Shrink a photo to at most `max` px on the long side and re-encode as JPEG.
export async function shrinkPhoto(file, max = 2000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((resolve) => c.toBlob((b) => resolve(b || file), 'image/jpeg', 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}
