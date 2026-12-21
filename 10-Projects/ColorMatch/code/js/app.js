import { normalizeHex, rgbToHex, contrastText } from './color.js';
import { rankMarkers, resolveItem, averageColor } from './matcher.js';
import { loadState, saveState, sanitizeState, uid, compareNumbers, nextNumber } from './store.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const sheet = $('#sheet');
const picker = $('#picker');
const photoInput = $('#photo-input');
const importInput = $('#import-input');

let state = loadState();
let ui = { tab: state.books.length || !state.markers.length ? 'book' : 'markers', hideDone: false };

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function commit() {
  try {
    saveState(state);
  } catch {
    toast('Не вдалося зберегти — можливо, памʼять браузера заповнена');
  }
  render();
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2600);
}

const activeBook = () => state.books.find((b) => b.id === state.activeBookId) || null;
const markerLabel = (m) => m.code || m.name || m.hex;

// ---------- Rendering ----------

function render() {
  document.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.tab === ui.tab) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  view.innerHTML = ui.tab === 'book' ? renderBook() : renderMarkers();
}

function renderBook() {
  const book = activeBook();
  if (!book) {
    return `
      <div class="empty">
        <div class="big">🖍️</div>
        <h1>Перша розмальовка</h1>
        <p>Додай книжку чи сторінку, внеси легенду «номер → колір», і я підкажу, яким маркером малювати кожен номер.</p>
        <button class="btn" data-action="new-book">＋ Створити розмальовку</button>
      </div>`;
  }

  const items = [...book.items].sort((a, b) => compareNumbers(a.number, b.number));
  const done = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  const visible = ui.hideDone ? items.filter((i) => !i.done) : items;

  const options = state.books
    .map((b) => `<option value="${esc(b.id)}" ${b.id === book.id ? 'selected' : ''}>${esc(b.title)}</option>`)
    .join('');

  const noMarkers = state.markers.length === 0
    ? `<div class="banner">Спершу додай свої маркери у «Мій набір» — тоді я зможу їх підібрати.
         <div><button class="btn small" data-action="tab" data-tab="markers">Перейти до набору</button></div></div>`
    : '';

  const rows = visible.map((item) => renderRow(item)).join('');

  return `
    <div class="book-head">
      <select data-action="switch-book" aria-label="Розмальовка">${options}</select>
      <button class="icon-btn" data-action="book-menu" aria-label="Дії з розмальовкою">✎</button>
    </div>
    <div class="progress">
      <div class="progress-bar"><span style="width:${pct}%"></span></div>
      <div class="progress-text">Розмальовано ${done} з ${items.length}</div>
    </div>
    ${noMarkers}
    ${items.length ? `
      <div class="legend-tools">
        <strong>Легенда</strong>
        <label class="toggle"><input type="checkbox" data-action="hide-done" ${ui.hideDone ? 'checked' : ''}> сховати готові</label>
      </div>
      <ul class="rows">${rows}</ul>`
    : `<div class="empty"><p>Легенда порожня. Додай номери з кольорами з книжки.</p></div>`}
    <button class="fab" data-action="new-item">＋ Номер</button>`;
}

function renderRow(item) {
  const { chosen, pinned } = resolveItem(item, state.markers);
  const pen = chosen
    ? `<span class="swatch" style="background:${chosen.marker.hex}"></span>
       <span class="pen-meta">
         <div class="pen-code">${esc(markerLabel(chosen.marker))}${pinned ? '<span class="pin">📌</span>' : ''}</div>
         <span class="chip ${chosen.quality.level}">${chosen.quality.label}</span>
       </span>`
    : `<span class="muted small">немає маркерів</span>`;
  return `
    <li class="row ${item.done ? 'done' : ''}">
      <span class="num" style="background:${item.hex};color:${contrastText(item.hex)}">${esc(item.number)}</span>
      <button class="row-main" data-action="edit-item" data-id="${esc(item.id)}" aria-label="Номер ${esc(item.number)}">
        <span class="arrow" aria-hidden="true">→</span>
        <span class="pen">${pen}</span>
      </button>
      <button class="check" data-action="toggle-done" data-id="${esc(item.id)}" aria-pressed="${item.done}" aria-label="Розмальовано">✓</button>
    </li>`;
}

function renderMarkers() {
  if (!state.markers.length) {
    return `
      <div class="empty">
        <div class="big">🎨</div>
        <h1>Мій набір</h1>
        <p>Додай маркери чи олівці, якими малюєш. Колір можна взяти піпеткою з фото викрасок.</p>
        <button class="btn" data-action="new-marker">＋ Додати маркер</button>
      </div>`;
  }
  const cards = [...state.markers]
    .sort((a, b) => compareNumbers(markerLabel(a), markerLabel(b)))
    .map(
      (m) => `
      <button class="marker-card" data-action="edit-marker" data-id="${esc(m.id)}">
        <span class="swatch" style="background:${m.hex}"></span>
        <span class="code">${esc(m.code || '—')}</span>
        <span class="name">${esc(m.name || m.hex)}</span>
      </button>`
    )
    .join('');
  return `
    <h1>Мій набір</h1>
    <p class="muted small">${state.markers.length} шт. Натисни на маркер, щоб змінити.</p>
    <div class="grid">${cards}</div>
    <button class="fab" data-action="new-marker">＋ Маркер</button>`;
}

// ---------- Sheets ----------

function openSheet(html, onAction) {
  sheet.innerHTML = `<div class="sheet-inner">${html}</div>`;
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close(); // tap on backdrop
    const btn = e.target.closest('[data-action]');
    if (btn) await onAction(btn.dataset.action, btn, e);
  };
  if (!sheet.open) sheet.showModal();
}

const closeSheet = () => sheet.open && sheet.close();

function colorField(hex) {
  return `
    <button type="button" class="color-field" data-action="pick-color">
      <span class="swatch" style="background:${hex}"></span>
      <span><strong>${hex}</strong><br><span class="muted small">Змінити колір / взяти з фото</span></span>
    </button>`;
}

function markerSheet(marker) {
  const isNew = !marker;
  const draft = marker ? { ...marker } : { id: uid(), code: '', name: '', hex: '#e64980' };
  const draw = () =>
    openSheet(
      `<div class="sheet-head"><h2>${isNew ? 'Новий маркер' : 'Маркер'}</h2>
         <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
       <div class="field"><label for="m-code">Код (як на ковпачку)</label>
         <input id="m-code" type="text" maxlength="20" placeholder="напр. R14" value="${esc(draft.code)}"></div>
       <div class="field"><label for="m-name">Назва (необовʼязково)</label>
         <input id="m-name" type="text" maxlength="80" placeholder="напр. Малиновий" value="${esc(draft.name)}"></div>
       <div class="field"><label>Колір</label>${colorField(draft.hex)}</div>
       <div class="actions">
         ${isNew ? '' : '<button class="btn danger" data-action="delete">Видалити</button>'}
         <button class="btn grow" data-action="save">Зберегти</button>
       </div>`,
      async (action) => {
        const read = () => {
          draft.code = $('#m-code', sheet).value.trim();
          draft.name = $('#m-name', sheet).value.trim();
        };
        if (action === 'close') return closeSheet();
        if (action === 'pick-color') {
          read();
          const hex = await pickColor(draft.hex);
          if (hex) draft.hex = hex;
          return draw();
        }
        if (action === 'save') {
          read();
          if (isNew) state.markers.push(draft);
          else Object.assign(state.markers.find((m) => m.id === draft.id), draft);
          closeSheet();
          commit();
          toast(isNew ? 'Маркер додано' : 'Збережено');
          if (isNew) markerSheet(null); // quick-add the next one
          return;
        }
        if (action === 'delete' && confirm('Видалити цей маркер?')) {
          state.markers = state.markers.filter((m) => m.id !== draft.id);
          state.books.forEach((b) => b.items.forEach((i) => i.markerId === draft.id && (i.markerId = null)));
          closeSheet();
          commit();
        }
      }
    );
  draw();
}

function itemSheet(item) {
  const book = activeBook();
  const isNew = !item;
  const draft = item ? { ...item } : { id: uid(), number: nextNumber(book.items), hex: '#74c0fc', markerId: null, done: false };
  const draw = () => {
    const { chosen, ranked } = resolveItem(draft, state.markers);
    const alts = ranked.slice(0, 3);
    if (chosen && !alts.includes(chosen)) alts.push(chosen);
    const altHtml = state.markers.length
      ? `<ul class="alts">${alts
          .map(
            (r) => `
          <li><button class="alt ${chosen && r.marker.id === chosen.marker.id ? 'chosen' : ''}" data-action="pin" data-id="${esc(r.marker.id)}">
            <span class="swatch" style="background:${r.marker.hex}"></span>
            <span class="grow"><strong>${esc(markerLabel(r.marker))}</strong> ${r.marker.name && r.marker.code ? `<span class="muted small">${esc(r.marker.name)}</span>` : ''}<br>
              <span class="chip ${r.quality.level}">${r.quality.label}</span> <span class="de">ΔE ${r.dE.toFixed(1)}</span></span>
            ${chosen && r.marker.id === chosen.marker.id ? '✓' : ''}
          </button></li>`
          )
          .join('')}</ul>
         ${draft.markerId ? '<button class="btn secondary small" data-action="unpin">Повернути автопідбір</button>' : '<p class="muted small">Обрано автоматично. Торкнись іншого, щоб закріпити свій вибір.</p>'}`
      : '<p class="muted small">У наборі ще немає маркерів.</p>';

    openSheet(
      `<div class="sheet-head"><h2>${isNew ? 'Новий номер' : `Номер ${esc(draft.number)}`}</h2>
         <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
       <div class="field"><label for="i-num">Номер у легенді</label>
         <input id="i-num" type="text" inputmode="numeric" maxlength="12" value="${esc(draft.number)}"></div>
       <div class="field"><label>Колір із легенди книжки</label>${colorField(draft.hex)}</div>
       <div class="field"><label>Чим малювати</label>${altHtml}</div>
       <div class="actions">
         ${isNew ? '' : '<button class="btn danger" data-action="delete">Видалити</button>'}
         <button class="btn grow" data-action="save">Зберегти</button>
       </div>`,
      async (action, btn) => {
        const read = () => (draft.number = $('#i-num', sheet).value.trim());
        if (action === 'close') return closeSheet();
        if (action === 'pick-color') {
          read();
          const hex = await pickColor(draft.hex);
          if (hex) draft.hex = hex;
          return draw();
        }
        if (action === 'pin') { read(); draft.markerId = btn.dataset.id; return draw(); }
        if (action === 'unpin') { read(); draft.markerId = null; return draw(); }
        if (action === 'save') {
          read();
          if (!draft.number) return toast('Вкажи номер');
          if (isNew) book.items.push(draft);
          else Object.assign(book.items.find((i) => i.id === draft.id), draft);
          closeSheet();
          commit();
          if (isNew) { toast(`Номер ${draft.number} додано`); itemSheet(null); }
          return;
        }
        if (action === 'delete' && confirm(`Видалити номер ${draft.number}?`)) {
          book.items = book.items.filter((i) => i.id !== draft.id);
          closeSheet();
          commit();
        }
      }
    );
  };
  draw();
}

function bookMenu() {
  const book = activeBook();
  openSheet(
    `<div class="sheet-head"><h2>${esc(book.title)}</h2>
       <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
     <div class="menu">
       <button class="btn secondary" data-action="new-book">＋ Нова розмальовка</button>
       <button class="btn secondary" data-action="rename">✎ Перейменувати</button>
       <button class="btn secondary" data-action="reset">↺ Скинути відмітки «розмальовано»</button>
       <button class="btn danger" data-action="delete">🗑 Видалити розмальовку</button>
     </div>`,
    (action) => {
      if (action === 'close') return closeSheet();
      closeSheet();
      if (action === 'new-book') return newBook();
      if (action === 'rename') {
        const title = prompt('Нова назва', book.title);
        if (title && title.trim()) { book.title = title.trim().slice(0, 80); commit(); }
      }
      if (action === 'reset' && confirm('Зняти всі відмітки?')) {
        book.items.forEach((i) => (i.done = false));
        commit();
      }
      if (action === 'delete' && confirm(`Видалити «${book.title}» разом із легендою?`)) {
        state.books = state.books.filter((b) => b.id !== book.id);
        state.activeBookId = state.books[0]?.id ?? null;
        commit();
      }
    }
  );
}

function appMenu() {
  openSheet(
    `<div class="sheet-head"><h2>Меню</h2>
       <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
     <div class="menu">
       <button class="btn secondary" data-action="export">⬇ Зберегти резервну копію</button>
       <button class="btn secondary" data-action="import">⬆ Відновити з копії</button>
     </div>
     <p class="muted small">Усі дані зберігаються лише на цьому телефоні. Роби копію час від часу, щоб нічого не загубити. Фото нікуди не надсилаються.</p>`,
    (action) => {
      if (action === 'close') return closeSheet();
      closeSheet();
      if (action === 'export') exportData();
      if (action === 'import') importInput.click();
    }
  );
}

function newBook() {
  const title = prompt('Назва розмальовки (книжка чи сторінка)', `Розмальовка ${state.books.length + 1}`);
  if (!title || !title.trim()) return;
  const book = { id: uid(), title: title.trim().slice(0, 80), items: [] };
  state.books.push(book);
  state.activeBookId = book.id;
  ui.tab = 'book';
  commit();
}

// ---------- Colour picker (palette, hex, eyedropper from photo) ----------

function pickColor(initial) {
  return new Promise((resolve) => {
    let current = normalizeHex(initial) || '#ff8787';
    let image = null; // { canvas, ctx, data }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (picker.open) picker.close();
      resolve(value);
    };

    picker.innerHTML = `
      <div class="sheet-inner">
        <div class="sheet-head"><h2>Колір</h2>
          <button class="icon-btn" data-action="cancel" aria-label="Скасувати">✕</button></div>
        <div class="picker-preview">
          <span class="swatch" id="p-swatch"></span>
          <div class="muted small">Обери на палітрі, введи код або сфотографуй викраску й торкнись потрібного місця.</div>
        </div>
        <div class="picker-row">
          <input type="color" id="p-native" aria-label="Палітра">
          <input type="text" id="p-hex" maxlength="7" aria-label="Код кольору" spellcheck="false" autocomplete="off">
        </div>
        <button class="btn secondary" data-action="photo">📷 Взяти колір з фото</button>
        <div class="photo-wrap" id="p-photo" hidden>
          <canvas id="p-canvas"></canvas>
          <span class="loupe" id="p-loupe" hidden></span>
        </div>
        <button class="btn block" data-action="done">Готово</button>
      </div>`;

    const swatch = $('#p-swatch', picker);
    const native = $('#p-native', picker);
    const hexInput = $('#p-hex', picker);
    const set = (hex, from) => {
      current = hex;
      swatch.style.background = hex;
      if (from !== 'native') native.value = hex;
      if (from !== 'text') hexInput.value = hex;
    };
    set(current);

    native.oninput = () => set(native.value, 'native');
    hexInput.oninput = () => {
      const h = normalizeHex(hexInput.value);
      if (h) set(h, 'text');
    };

    const canvas = $('#p-canvas', picker);
    const loupe = $('#p-loupe', picker);
    const sample = (e) => {
      if (!image) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
      const y = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
      const radius = Math.max(2, Math.round(canvas.width / 200));
      const hex = rgbToHex(averageColor(image.data, canvas.width, canvas.height, x, y, radius));
      set(hex);
      loupe.hidden = false;
      loupe.style.left = `${e.clientX - rect.left}px`;
      loupe.style.top = `${e.clientY - rect.top}px`;
      loupe.style.background = hex;
    };
    let dragging = false;
    canvas.onpointerdown = (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); sample(e); };
    canvas.onpointermove = (e) => dragging && sample(e);
    canvas.onpointerup = canvas.onpointercancel = () => (dragging = false);

    photoInput.value = '';
    photoInput.onchange = async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      try {
        const img = await loadImage(file);
        const maxW = 1200;
        const scale = Math.min(1, maxW / img.naturalWidth);
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        image = { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
        URL.revokeObjectURL(img.src);
        $('#p-photo', picker).hidden = false;
        loupe.hidden = true;
        toast('Торкнись кольору на фото');
      } catch {
        toast('Не вдалося відкрити фото');
      }
    };

    picker.onclick = (e) => {
      if (e.target === picker) return finish(null);
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'cancel') finish(null);
      if (action === 'done') finish(current);
      if (action === 'photo') photoInput.click();
    };
    picker.onclose = () => finish(null);
    picker.showModal();
  });
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

// ---------- Backup ----------

function exportData() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `colormatch-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Копію збережено');
}

importInput.onchange = async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (!file) return;
  try {
    const next = sanitizeState(JSON.parse(await file.text()));
    if (!confirm(`Замінити поточні дані копією? (${next.markers.length} маркерів, ${next.books.length} розмальовок)`)) return;
    state = next;
    commit();
    toast('Дані відновлено');
  } catch (err) {
    toast(err instanceof SyntaxError ? 'Файл пошкоджений' : err.message);
  }
};

// ---------- Global events ----------

document.addEventListener('click', (e) => {
  if (sheet.contains(e.target) || picker.contains(e.target)) return;
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  const book = activeBook();
  switch (action) {
    case 'tab': ui.tab = btn.dataset.tab; render(); window.scrollTo(0, 0); break;
    case 'open-menu': appMenu(); break;
    case 'new-book': newBook(); break;
    case 'book-menu': bookMenu(); break;
    case 'new-item': itemSheet(null); break;
    case 'edit-item': itemSheet(book.items.find((i) => i.id === id)); break;
    case 'toggle-done': {
      const item = book.items.find((i) => i.id === id);
      item.done = !item.done;
      commit();
      break;
    }
    case 'new-marker': markerSheet(null); break;
    case 'edit-marker': markerSheet(state.markers.find((m) => m.id === id)); break;
  }
});

document.addEventListener('change', (e) => {
  const action = e.target.dataset?.action;
  if (action === 'switch-book') { state.activeBookId = e.target.value; commit(); }
  if (action === 'hide-done') { ui.hideDone = e.target.checked; render(); }
});

render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Exposed for debugging / automated checks only.
window.__colormatch = { get state() { return state; }, rankMarkers };
