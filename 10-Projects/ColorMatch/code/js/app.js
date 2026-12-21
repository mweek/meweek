import { normalizeHex, rgbToHex, contrastText } from './color.js';
import { createMatcher, averageColor } from './matcher.js';
import { MEDIA, PAPERS, onPaper, whiteBalance } from './paper.js';
import { loadState, saveState, sanitizeState, uid, compareNumbers, nextNumber } from './store.js';
import { initImages, putImage, getImage, deleteImage, shrinkPhoto } from './images.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const sheet = $('#sheet');
const picker = $('#picker');
const ask = $('#ask');
const viewer = $('#viewer');
const photoInput = $('#photo-input');
const pagesInput = $('#pages-input');
const importInput = $('#import-input');

// ---------- State & storage ----------

const storageOk = (() => {
  try {
    localStorage.setItem('colormatch:probe', '1');
    localStorage.removeItem('colormatch:probe');
    return true;
  } catch {
    return false;
  }
})();
const hadStored = storageOk && localStorage.getItem('colormatch:v1') !== null;
let state = loadState(storageOk ? localStorage : null);
let imagesPersistent = true;
const ui = { tab: 'book', hideDone: false };

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let matcher = null;
let matcherSig = '';
function getMatcher() {
  const sig = JSON.stringify([state.settings, state.markers.map((m) => [m.id, m.hex, m.source])]);
  if (sig !== matcherSig) {
    matcher = createMatcher(state.markers, state.settings);
    matcherSig = sig;
  }
  return matcher;
}

function commit() {
  if (storageOk) {
    try {
      saveState(state);
    } catch {
      toast('Не вдалося зберегти — памʼять браузера заповнена');
    }
  }
  render();
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  // A popover sits in the top layer, so the toast shows above open dialogs.
  if (el.showPopover) {
    try { el.hidePopover(); } catch { /* not shown */ }
    el.showPopover();
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
    try { el.hidePopover?.(); } catch { /* not shown */ }
  }, 2600);
}

const activeBook = () => state.books.find((b) => b.id === state.activeBookId) || null;
const markerLabel = (m) => m.code || m.name || m.hex;
const paperHex = (m, layers = 1) => onPaper([m], state.settings, layers);

// ---------- Images (page photos) ----------

const urlCache = new Map();
async function imageUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const blob = await getImage(id);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urlCache.set(id, url);
  return url;
}
function hydrateImages(root = document) {
  root.querySelectorAll('img[data-img]:not([src])').forEach(async (img) => {
    const url = await imageUrl(img.dataset.img);
    if (url) img.src = url;
    else img.closest('.thumb')?.classList.add('missing');
  });
}

// ---------- Rendering ----------

function render() {
  document.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.tab === ui.tab) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  view.innerHTML = (ui.tab === 'book' ? renderBook() : renderMarkers()) + storageBanner();
  hydrateImages(view);
}

function storageBanner() {
  if (storageOk && imagesPersistent) return '';
  return `<div class="banner">У цьому перегляді ${storageOk ? 'фото сторінок' : 'дані'} не зберігаються після закриття. Зроби резервну копію в меню ⋯.</div>`;
}

function recipeLabel(c) {
  if (!c) return '';
  const [a, b] = c.markers;
  if (c.kind === '2') return `${esc(markerLabel(a))} <span class="muted">× 2 шари</span>`;
  if (c.kind === 'm') return `${esc(markerLabel(a))} <span class="muted">+</span> ${esc(markerLabel(b))}`;
  return esc(markerLabel(a));
}
function recipeHint(c) {
  if (c.kind === '2') return 'другий шар після висихання першого';
  if (c.kind === 'm') return `спершу ${markerLabel(c.markers[0])}, зверху ${markerLabel(c.markers[1])}`;
  return '';
}
function recipeSwatch(c, cls = '') {
  if (c.kind === 'm') {
    return `<span class="mix ${cls}"><span class="swatch" style="background:${c.hex}"></span>
      <span class="mini" style="background:${paperHex(c.markers[0])}"></span><span class="mini b" style="background:${paperHex(c.markers[1])}"></span></span>`;
  }
  return `<span class="swatch ${cls}" style="background:${c.hex}"></span>`;
}

function renderBook() {
  const book = activeBook();
  if (!book) {
    return `
      <div class="empty">
        <div class="big">🖍️</div>
        <h1>Перша розмальовка</h1>
        <p>Додай книжку чи сторінку, фото сторінок і легенду «номер → колір» — я підкажу, яким маркером малювати кожен номер і як він ляже на папір.</p>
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
  const noMarkers = state.markers.length
    ? ''
    : `<div class="banner">Спершу додай свої маркери у «Мій набір» — тоді я зможу їх підібрати.
         <div><button class="btn small" data-action="tab" data-tab="markers">Перейти до набору</button></div></div>`;
  const pages = book.pages
    .map(
      (p, i) => `<button class="thumb" data-action="open-page" data-id="${esc(p.id)}" aria-label="Сторінка ${i + 1}">
        <img data-img="${esc(p.imageId)}" alt=""><span>${esc(p.title || `Стор. ${i + 1}`)}</span></button>`
    )
    .join('');
  const m = getMatcher();
  const rows = visible.map((item) => renderRow(item, m)).join('');

  return `
    <div class="book-head">
      <select data-action="switch-book" aria-label="Розмальовка">${options}</select>
      <button class="icon-btn" data-action="book-menu" aria-label="Дії з розмальовкою">✎</button>
    </div>
    <div class="progress">
      <div class="progress-bar"><span style="width:${pct}%"></span></div>
      <div class="progress-text">Розмальовано ${done} з ${items.length} · ${esc(MEDIA[state.settings.medium].label.toLowerCase())}</div>
    </div>
    <div class="pages">
      ${pages}
      <button class="thumb add" data-action="add-pages"><span class="plus">＋</span><span>Фото сторінки</span></button>
    </div>
    ${noMarkers}
    ${items.length ? `
      <div class="legend-tools">
        <strong>Легенда</strong>
        <label class="toggle"><input type="checkbox" data-action="hide-done" ${ui.hideDone ? 'checked' : ''}> сховати готові</label>
      </div>
      <ul class="rows">${rows}</ul>`
    : `<div class="empty small-empty"><p>Легенда порожня. Натисни «＋ Номер» і візьми кольори піпеткою з фото сторінки.</p></div>`}
    <button class="fab" data-action="new-item">＋ Номер</button>`;
}

function renderRow(item, m) {
  const { chosen, pinned } = m.resolve(item);
  const pen = chosen
    ? `${recipeSwatch(chosen)}
       <span class="pen-meta">
         <div class="pen-code">${recipeLabel(chosen)}${pinned ? '<span class="pin">📌</span>' : ''}</div>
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
  const s = state.settings;
  const paperName = Object.values(PAPERS).find((p) => p.hex === s.paper)?.label || 'свій';
  const settingsCard = `
    <button class="settings-card" data-action="settings">
      <span class="paper-dot" style="background:${s.paper}"></span>
      <span><strong>${esc(MEDIA[s.medium].label)}</strong><br><span class="muted small">Папір: ${esc(paperName.toLowerCase())} · ${s.combos && MEDIA[s.medium].transparent ? 'шари й змішування увімкнено' : 'без змішування'}</span></span>
      <span class="muted">⚙</span>
    </button>`;
  if (!state.markers.length) {
    return `
      ${settingsCard}
      <div class="empty">
        <div class="big">🎨</div>
        <h1>Мій набір</h1>
        <p>Додай маркери чи олівці, якими малюєш. Найточніше — зроби викраски на папері своєї книжки, сфотографуй і візьми колір піпеткою.</p>
        <button class="btn" data-action="new-marker">＋ Додати маркер</button>
      </div>`;
  }
  const cards = [...state.markers]
    .sort((a, b) => compareNumbers(markerLabel(a), markerLabel(b)))
    .map(
      (mk) => `
      <button class="marker-card" data-action="edit-marker" data-id="${esc(mk.id)}">
        <span class="swatch" style="background:${paperHex(mk)}"></span>
        ${mk.source === 'nominal' ? `<span class="nominal" style="background:${mk.hex}" title="колір за кодом"></span>` : ''}
        <span class="code">${esc(mk.code || '—')}</span>
        <span class="name">${esc(mk.name || (mk.source === 'swatch' ? 'з викраски' : mk.hex))}</span>
      </button>`
    )
    .join('');
  return `
    ${settingsCard}
    <h1>Мій набір</h1>
    <p class="muted small">${state.markers.length} шт. Великий кружок — як ляже на папір, маленький — колір за кодом.</p>
    <div class="grid">${cards}</div>
    <button class="fab" data-action="new-marker">＋ Маркер</button>`;
}

// ---------- In-page dialogs (alert/confirm/prompt are blocked in artifacts) ----------

function askDialog(html, focusSel) {
  return new Promise((resolve) => {
    ask.innerHTML = `<form class="sheet-inner" method="dialog">${html}</form>`;
    const form = $('form', ask);
    let result = null;
    form.onsubmit = (e) => {
      e.preventDefault();
      result = form.elements.text ? form.elements.text.value : true;
      ask.close();
    };
    ask.onclose = () => resolve(result);
    ask.onclick = (e) => (e.target === ask || e.target.closest('[data-cancel]')) && ask.close();
    ask.showModal();
    if (focusSel) $(focusSel, ask)?.focus();
  });
}

async function askText(title, value = '', label = '') {
  const r = await askDialog(
    `<h2>${esc(title)}</h2>
     <div class="field">${label ? `<label for="ask-text">${esc(label)}</label>` : ''}
       <input id="ask-text" name="text" type="text" maxlength="80" value="${esc(value)}" autocomplete="off"></div>
     <div class="actions"><button type="button" class="btn secondary" data-cancel>Скасувати</button><button class="btn grow">Готово</button></div>`,
    '#ask-text'
  );
  return typeof r === 'string' && r.trim() ? r.trim().slice(0, 80) : null;
}

async function askConfirm(text, okLabel = 'Так') {
  const r = await askDialog(
    `<p class="confirm-text">${esc(text)}</p>
     <div class="actions"><button type="button" class="btn secondary" data-cancel>Скасувати</button><button class="btn danger grow">${esc(okLabel)}</button></div>`
  );
  return r === true;
}

// ---------- Sheets ----------

function openSheet(html, onAction, onChange) {
  sheet.innerHTML = `<div class="sheet-inner">${html}</div>`;
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const btn = e.target.closest('[data-action]');
    if (btn && btn.tagName !== 'INPUT') await onAction(btn.dataset.action, btn, e);
  };
  sheet.onchange = onChange ? (e) => onChange(e.target) : null;
  if (!sheet.open) sheet.showModal();
  hydrateImages(sheet);
}
const closeSheet = () => sheet.open && sheet.close();

function colorField(hex, note) {
  return `
    <button type="button" class="color-field" data-action="pick-color">
      <span class="swatch" style="background:${hex}"></span>
      <span><strong>${hex}</strong><br><span class="muted small">${note || 'Змінити колір / взяти з фото'}</span></span>
    </button>`;
}

function markerSheet(marker) {
  const isNew = !marker;
  const draft = marker ? { ...marker } : { id: uid(), code: '', name: '', hex: '#e64980', source: 'nominal' };
  const draw = () => {
    const p1 = paperHex(draft, 1);
    const p2 = paperHex(draft, 2);
    const layered = MEDIA[state.settings.medium].transparent;
    openSheet(
      `<div class="sheet-head"><h2>${isNew ? 'Новий маркер' : 'Маркер'}</h2>
         <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
       <div class="field"><label for="m-code">Код (як на ковпачку)</label>
         <input id="m-code" type="text" maxlength="20" placeholder="напр. R14" value="${esc(draft.code)}"></div>
       <div class="field"><label for="m-name">Назва (необовʼязково)</label>
         <input id="m-name" type="text" maxlength="80" placeholder="напр. Малиновий" value="${esc(draft.name)}"></div>
       <div class="field"><label>Колір</label>${colorField(draft.hex)}</div>
       <div class="field"><label>Звідки колір</label>
         <div class="seg">
           <label><input type="radio" name="src" value="swatch" ${draft.source === 'swatch' ? 'checked' : ''}> З викраски на папері <span class="muted small">(точно)</span></label>
           <label><input type="radio" name="src" value="nominal" ${draft.source === 'nominal' ? 'checked' : ''}> За кодом / з сайту / ковпачка</label>
         </div></div>
       <div class="paper-preview">
         <div><span class="swatch lg" style="background:${p1}"></span><span class="small">1 шар</span></div>
         ${layered ? `<div><span class="swatch lg" style="background:${p2}"></span><span class="small">2 шари</span></div>` : ''}
         <p class="muted small">Так ${draft.source === 'swatch' ? 'виглядає на твоєму папері' : 'приблизно ляже на папір'}: ${esc(MEDIA[state.settings.medium].label.toLowerCase())}.</p>
       </div>
       <div class="actions">
         ${isNew ? '' : '<button class="btn danger" data-action="delete">Видалити</button>'}
         <button class="btn grow" data-action="save">Зберегти</button>
       </div>`,
      async (action) => {
        read();
        if (action === 'close') return closeSheet();
        if (action === 'pick-color') {
          const res = await pickColor(draft.hex);
          if (res) {
            draft.hex = res.hex;
            if (res.fromPhoto) draft.source = 'swatch';
          }
          return draw();
        }
        if (action === 'save') {
          if (isNew) state.markers.push(draft);
          else Object.assign(state.markers.find((m) => m.id === draft.id), draft);
          closeSheet();
          commit();
          toast(isNew ? 'Маркер додано' : 'Збережено');
          if (isNew) markerSheet(null); // quick-add the next one
          return;
        }
        if (action === 'delete' && (await askConfirm('Видалити цей маркер?', 'Видалити'))) {
          state.markers = state.markers.filter((m) => m.id !== draft.id);
          state.books.forEach((b) => b.items.forEach((i) => i.pick?.includes(draft.id) && (i.pick = null)));
          closeSheet();
          commit();
        }
      },
      (el) => {
        if (el.name === 'src') { read(); draft.source = el.value; draw(); }
      }
    );
  };
  const read = () => {
    const c = $('#m-code', sheet);
    if (!c) return;
    draft.code = c.value.trim();
    draft.name = $('#m-name', sheet).value.trim();
  };
  draw();
}

function itemSheet(item) {
  const book = activeBook();
  const isNew = !item;
  const draft = item ? { ...item } : { id: uid(), number: nextNumber(book.items), hex: '#74c0fc', pick: null, done: false };
  const read = () => {
    const n = $('#i-num', sheet);
    if (n) draft.number = n.value.trim();
  };
  const draw = () => {
    const { chosen, options } = getMatcher().resolve(draft);
    const optHtml = state.markers.length
      ? `<ul class="alts">${options
          .map(
            (c) => `
          <li><button class="alt ${chosen && c.key === chosen.key ? 'chosen' : ''}" data-action="pin" data-key="${esc(c.key)}">
            ${recipeSwatch(c)}
            <span class="grow"><strong>${recipeLabel(c)}</strong>
              ${recipeHint(c) ? `<br><span class="muted small">${esc(recipeHint(c))}</span>` : ''}<br>
              <span class="chip ${c.quality.level}">${c.quality.label}</span> <span class="de">ΔE ${c.dE.toFixed(1)}</span></span>
            ${chosen && c.key === chosen.key ? '✓' : ''}
          </button></li>`
          )
          .join('')}</ul>
         ${draft.pick ? '<button class="btn secondary small" data-action="unpin">Повернути автопідбір</button>' : '<p class="muted small">Обрано автоматично з урахуванням того, як маркер ляже на папір. Торкнись іншого варіанта, щоб закріпити.</p>'}`
      : '<p class="muted small">У наборі ще немає маркерів.</p>';

    openSheet(
      `<div class="sheet-head"><h2>${isNew ? 'Новий номер' : `Номер ${esc(draft.number)}`}</h2>
         <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
       <div class="field"><label for="i-num">Номер у легенді</label>
         <input id="i-num" type="text" inputmode="numeric" maxlength="12" value="${esc(draft.number)}"></div>
       <div class="field"><label>Колір із легенди книжки</label>${colorField(draft.hex, 'Змінити / взяти з фото сторінки')}</div>
       ${chosen ? `<div class="compare"><div><span class="swatch lg" style="background:${draft.hex}"></span><span class="small">треба</span></div>
         <span class="arrow">→</span><div>${recipeSwatch(chosen, 'lg')}<span class="small">вийде на папері</span></div></div>` : ''}
       <div class="field"><label>Чим малювати</label>${optHtml}</div>
       <div class="actions">
         ${isNew ? '' : '<button class="btn danger" data-action="delete">Видалити</button>'}
         <button class="btn grow" data-action="save">Зберегти</button>
       </div>`,
      async (action, btn) => {
        read();
        if (action === 'close') return closeSheet();
        if (action === 'pick-color') {
          const res = await pickColor(draft.hex);
          if (res) draft.hex = res.hex;
          return draw();
        }
        if (action === 'pin') { draft.pick = btn.dataset.key; return draw(); }
        if (action === 'unpin') { draft.pick = null; return draw(); }
        if (action === 'save') {
          if (!draft.number) return toast('Вкажи номер');
          if (isNew) book.items.push(draft);
          else Object.assign(book.items.find((i) => i.id === draft.id), draft);
          closeSheet();
          commit();
          if (isNew) { toast(`Номер ${draft.number} додано`); itemSheet(null); }
          return;
        }
        if (action === 'delete' && (await askConfirm(`Видалити номер ${draft.number}?`, 'Видалити'))) {
          book.items = book.items.filter((i) => i.id !== draft.id);
          closeSheet();
          commit();
        }
      }
    );
  };
  draw();
}

function settingsSheet() {
  const s = state.settings;
  const custom = !Object.values(PAPERS).some((p) => p.hex === s.paper);
  openSheet(
    `<div class="sheet-head"><h2>Папір і матеріал</h2>
       <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
     <div class="field"><label>Чим малюєш</label><div class="seg">
       ${Object.entries(MEDIA).map(([k, m]) => `<label><input type="radio" name="medium" value="${k}" ${s.medium === k ? 'checked' : ''}> ${esc(m.label)}</label>`).join('')}
     </div></div>
     <div class="field"><label>Папір книжки</label><div class="papers">
       ${Object.values(PAPERS).map((p) => `<button class="paper ${s.paper === p.hex ? 'on' : ''}" data-action="paper" data-hex="${p.hex}"><span class="paper-dot" style="background:${p.hex}"></span>${esc(p.label)}</button>`).join('')}
       <button class="paper ${custom ? 'on' : ''}" data-action="paper-custom"><span class="paper-dot" style="background:${custom ? s.paper : '#fff'}"></span>Свій (з фото)</button>
     </div></div>
     <label class="toggle big-toggle"><input type="checkbox" name="combos" ${s.combos ? 'checked' : ''} ${MEDIA[s.medium].transparent ? '' : 'disabled'}>
       Пропонувати 2 шари та змішування двох маркерів</label>
     <p class="muted small">Прозорі маркери на папері світліші й трохи тьмяніші, ніж на екрані, а папір їх підфарбовує. Я враховую це під час підбору. Модель наближена, тож найточніше — зробити викраски на папері книжки й узяти колір з їхнього фото.</p>`,
    async (action, btn) => {
      if (action === 'close') return closeSheet();
      if (action === 'paper') { s.paper = btn.dataset.hex; commit(); return settingsSheet(); }
      if (action === 'paper-custom') {
        const res = await pickColor(s.paper, { title: 'Колір паперу' });
        if (res) { s.paper = res.hex; commit(); }
        return settingsSheet();
      }
    },
    (el) => {
      if (el.name === 'medium') s.medium = el.value;
      if (el.name === 'combos') s.combos = el.checked;
      commit();
      settingsSheet();
    }
  );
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
    async (action) => {
      closeSheet();
      if (action === 'new-book') return newBook();
      if (action === 'rename') {
        const title = await askText('Нова назва', book.title);
        if (title) { book.title = title; commit(); }
      }
      if (action === 'reset' && (await askConfirm('Зняти всі відмітки «розмальовано»?', 'Зняти'))) {
        book.items.forEach((i) => (i.done = false));
        commit();
      }
      if (action === 'delete' && (await askConfirm(`Видалити «${book.title}» разом із легендою та фото?`, 'Видалити'))) {
        book.pages.forEach((p) => deleteImage(p.imageId));
        state.books = state.books.filter((b) => b.id !== book.id);
        state.activeBookId = state.books[0]?.id ?? null;
        commit();
      }
    }
  );
}

async function newBook() {
  const title = await askText('Нова розмальовка', `Розмальовка ${state.books.length + 1}`, 'Назва книжки чи сторінки, напр. «Том 11, стор. 5»');
  if (!title) return;
  const book = { id: uid(), title, pages: [], items: [] };
  state.books.push(book);
  state.activeBookId = book.id;
  ui.tab = 'book';
  commit();
}

// ---------- Page photos ----------

pagesInput.onchange = async () => {
  const files = [...(pagesInput.files || [])];
  pagesInput.value = '';
  const book = activeBook();
  if (!book || !files.length) return;
  toast('Додаю фото…');
  for (const f of files) {
    try {
      const blob = await shrinkPhoto(f);
      const imageId = uid();
      await putImage(imageId, blob);
      book.pages.push({ id: uid(), imageId, title: '' });
    } catch {
      toast('Не вдалося відкрити одне з фото');
    }
  }
  commit();
  toast(files.length > 1 ? `Додано фото: ${files.length}` : 'Фото додано');
};

async function openPage(page) {
  const book = activeBook();
  const idx = book.pages.indexOf(page);
  const url = await imageUrl(page.imageId);
  let zoom = 1;
  viewer.innerHTML = `
    <div class="viewer-bar">
      <button class="icon-btn" data-v="close" aria-label="Закрити">✕</button>
      <strong>${esc(page.title || `Сторінка ${idx + 1}`)}</strong>
      <span class="grow"></span>
      <button class="icon-btn" data-v="out" aria-label="Зменшити">−</button>
      <button class="icon-btn" data-v="in" aria-label="Збільшити">＋</button>
      <button class="icon-btn" data-v="rename" aria-label="Перейменувати">✎</button>
      <button class="icon-btn" data-v="delete" aria-label="Видалити фото">🗑</button>
    </div>
    <div class="viewer-scroll">${url ? `<img src="${url}" alt="">` : '<p class="muted">Фото недоступне в цьому перегляді.</p>'}</div>`;
  const img = $('.viewer-scroll img', viewer);
  viewer.onclick = async (e) => {
    const a = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'close') viewer.close();
    if (a === 'in' || a === 'out') {
      zoom = Math.max(1, Math.min(5, zoom * (a === 'in' ? 1.5 : 1 / 1.5)));
      if (img) img.style.width = `${zoom * 100}%`;
    }
    if (a === 'rename') {
      const t = await askText('Назва сторінки', page.title, 'напр. «Сова» або «стор. 12»');
      if (t) { page.title = t.slice(0, 40); commit(); viewer.close(); }
    }
    if (a === 'delete' && (await askConfirm('Видалити це фото сторінки?', 'Видалити'))) {
      book.pages = book.pages.filter((p) => p !== page);
      deleteImage(page.imageId);
      viewer.close();
      commit();
    }
  };
  viewer.showModal();
}

// ---------- Colour picker (palette, hex, eyedropper from photo, white balance) ----------

function pickColor(initial, opts = {}) {
  return new Promise((resolve) => {
    let current = normalizeHex(initial) || '#ff8787';
    let fromPhoto = false;
    let image = null;
    let white = null;
    let mode = 'pick';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (picker.open) picker.close();
      resolve(value);
    };
    const book = activeBook();
    const pages = book?.pages || [];

    picker.innerHTML = `
      <div class="sheet-inner">
        <div class="sheet-head"><h2>${esc(opts.title || 'Колір')}</h2>
          <button class="icon-btn" data-action="cancel" aria-label="Скасувати">✕</button></div>
        <div class="picker-preview">
          <span class="swatch" id="p-swatch"></span>
          <div class="muted small">Обери на палітрі, введи код або відкрий фото й торкнись потрібного місця. Для точності спершу торкнись білого паперу на фото.</div>
        </div>
        <div class="picker-row">
          <input type="color" id="p-native" aria-label="Палітра">
          <input type="text" id="p-hex" maxlength="7" aria-label="Код кольору" spellcheck="false" autocomplete="off">
        </div>
        ${pages.length ? `<div class="pages small-pages">${pages.map((p, i) => `<button class="thumb" data-action="use-page" data-img="${esc(p.imageId)}"><img data-img="${esc(p.imageId)}" alt=""><span>${esc(p.title || `Стор. ${i + 1}`)}</span></button>`).join('')}</div>` : ''}
        <button class="btn secondary" data-action="photo">📷 ${pages.length ? 'Інше фото' : 'Взяти колір з фото'}</button>
        <div id="p-photo" hidden>
          <div class="wb-row">
            <button class="btn secondary small" data-action="white">⚪ Торкнутись білого паперу</button>
            <span class="small muted" id="p-wb">баланс білого: не задано</span>
          </div>
          <div class="photo-wrap">
            <canvas id="p-canvas"></canvas>
            <span class="loupe" id="p-loupe" hidden></span>
          </div>
        </div>
        <button class="btn block" data-action="done">Готово</button>
      </div>`;
    hydrateImages(picker);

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
    native.oninput = () => { fromPhoto = false; set(native.value, 'native'); };
    hexInput.oninput = () => {
      const h = normalizeHex(hexInput.value);
      if (h) { fromPhoto = false; set(h, 'text'); }
    };

    const canvas = $('#p-canvas', picker);
    const loupe = $('#p-loupe', picker);
    const wbLabel = $('#p-wb', picker);
    const whiteBtn = $('[data-action="white"]', picker);
    const sample = (e, commitTap) => {
      if (!image) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
      const y = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
      const radius = Math.max(2, Math.round(canvas.width / 200));
      const rgb = averageColor(image, canvas.width, canvas.height, x, y, radius);
      loupe.hidden = false;
      loupe.style.left = `${e.clientX - rect.left}px`;
      loupe.style.top = `${e.clientY - rect.top}px`;
      if (mode === 'white') {
        loupe.style.background = rgbToHex(rgb);
        if (commitTap) {
          white = rgb;
          mode = 'pick';
          whiteBtn.classList.remove('on');
          wbLabel.textContent = 'баланс білого: задано ✓';
          toast('Тепер торкнись потрібного кольору');
        }
        return;
      }
      const hex = white ? whiteBalance(rgb, white, state.settings.paper) : rgbToHex(rgb);
      loupe.style.background = hex;
      fromPhoto = true;
      set(hex);
    };
    let dragging = false;
    canvas.onpointerdown = (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); sample(e, false); };
    canvas.onpointermove = (e) => dragging && sample(e, false);
    canvas.onpointerup = (e) => { if (dragging) sample(e, true); dragging = false; };
    canvas.onpointercancel = () => (dragging = false);

    const showImage = async (blobOrFile) => {
      const url = URL.createObjectURL(blobOrFile);
      try {
        const img = await new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = rej;
          i.src = url;
        });
        const scale = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        image = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        white = null;
        wbLabel.textContent = 'баланс білого: не задано';
        $('#p-photo', picker).hidden = false;
        loupe.hidden = true;
        $('#p-photo', picker).scrollIntoView({ block: 'nearest' });
      } catch {
        toast('Не вдалося відкрити фото');
      } finally {
        URL.revokeObjectURL(url);
      }
    };

    photoInput.value = '';
    photoInput.onchange = () => photoInput.files?.[0] && showImage(photoInput.files[0]);

    picker.onclick = async (e) => {
      if (e.target === picker) return finish(null);
      const btn = e.target.closest('[data-action]');
      const action = btn?.dataset.action;
      if (action === 'cancel') finish(null);
      if (action === 'done') finish({ hex: current, fromPhoto });
      if (action === 'photo') photoInput.click();
      if (action === 'use-page') {
        const blob = await getImage(btn.dataset.img);
        if (blob) showImage(blob);
        else toast('Фото недоступне');
      }
      if (action === 'white') {
        mode = mode === 'white' ? 'pick' : 'white';
        whiteBtn.classList.toggle('on', mode === 'white');
        if (mode === 'white') toast('Торкнись чистого білого паперу на фото');
      }
    };
    picker.onclose = () => finish(null);
    picker.showModal();
  });
}

// ---------- Backup ----------

function backupSheet() {
  const json = JSON.stringify(state);
  openSheet(
    `<div class="sheet-head"><h2>Резервна копія</h2>
       <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
     <p class="muted small">Дані зберігаються лише в цьому браузері. Копія містить набір, налаштування й легенди (без фото сторінок — їх легко додати знову).</p>
     <div class="menu">
       <button class="btn secondary" data-action="download">⬇ Зберегти файл копії</button>
       <button class="btn secondary" data-action="copy">📋 Скопіювати копію як текст</button>
       <button class="btn secondary" data-action="import-file">⬆ Відновити з файлу</button>
     </div>
     <div class="field"><label for="b-text">Або встав текст копії сюди</label>
       <textarea id="b-text" rows="3" placeholder='{"version":2,…}'></textarea></div>
     <button class="btn secondary" data-action="import-text">Відновити з тексту</button>`,
    async (action) => {
      if (action === 'close') return closeSheet();
      if (action === 'download') {
        const name = `colormatch-${new Date().toLocaleDateString('sv')}.json`;
        try {
          const dl = await window.claude?.use?.('downloads');
          if (dl) await dl.save({ filename: name, data: json });
          else if (window.claude) throw new Error('downloads unavailable'); // sandbox blocks direct downloads
          else downloadDirect(name, json);
          toast('Копію збережено');
        } catch {
          toast('Збереження файлу недоступне — скопіюй як текст');
        }
      }
      if (action === 'copy') {
        try {
          await navigator.clipboard.writeText(json);
          toast('Скопійовано — встав у нотатки чи надішли собі');
        } catch {
          const ta = $('#b-text', sheet);
          ta.value = json;
          ta.select();
          toast('Не вдалося скопіювати автоматично — виділи текст у полі');
        }
      }
      if (action === 'import-file') importInput.click();
      if (action === 'import-text') {
        const text = $('#b-text', sheet).value.trim();
        if (text) await importJson(text);
      }
    }
  );
}

function downloadDirect(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importJson(text) {
  try {
    const next = sanitizeState(JSON.parse(text));
    const ok = await askConfirm(`Замінити поточні дані копією? (${next.markers.length} маркерів, ${next.books.length} розмальовок)`, 'Замінити');
    if (!ok) return;
    // Keep page photos of books that still exist on this device.
    const oldPages = new Map(state.books.map((b) => [b.id, b.pages]));
    next.books.forEach((b) => { if (!b.pages.length && oldPages.has(b.id)) b.pages = oldPages.get(b.id); });
    state = next;
    closeSheet();
    commit();
    toast('Дані відновлено');
  } catch (err) {
    toast(err instanceof SyntaxError ? 'Текст копії пошкоджений' : err.message);
  }
}

importInput.onchange = async () => {
  const file = importInput.files?.[0];
  importInput.value = '';
  if (file) await importJson(await file.text());
};

// ---------- Global events ----------

document.addEventListener('click', (e) => {
  if ([sheet, picker, ask, viewer].some((d) => d.contains(e.target))) return;
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  const book = activeBook();
  switch (action) {
    case 'tab': ui.tab = btn.dataset.tab; render(); window.scrollTo(0, 0); break;
    case 'open-menu': backupSheet(); break;
    case 'settings': settingsSheet(); break;
    case 'new-book': newBook(); break;
    case 'book-menu': bookMenu(); break;
    case 'add-pages': pagesInput.click(); break;
    case 'open-page': openPage(book.pages.find((p) => p.id === id)); break;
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
  if ([sheet, picker, ask, viewer].some((d) => d.contains(e.target))) return;
  const action = e.target.dataset?.action;
  if (action === 'switch-book') { state.activeBookId = e.target.value; commit(); }
  if (action === 'hide-done') { ui.hideDone = e.target.checked; render(); }
});

// ---------- Boot ----------

function start(hotData) {
  // When this view cannot keep localStorage, fall back to the state carried over a reload.
  if (!hadStored && hotData && typeof hotData === 'object' && Array.isArray(hotData.markers)) {
    try { state = sanitizeState(hotData); } catch { /* ignore */ }
  }
  ui.tab = state.books.length || !state.markers.length ? 'book' : 'markers';
  render();
  initImages().then((ok) => {
    imagesPersistent = ok;
    if (!ok) render();
  });
}

const hot = window.claude?.hot;
hot?.snapshot?.(() => state);
if (hot?.ready) hot.ready(start);
else start(hot?.data);

const isArtifact = Boolean(window.claude);
if (!isArtifact && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Exposed for debugging / automated checks only.
window.__colormatch = { get state() { return state; } };
