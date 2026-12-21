import { normalizeHex, rgbToHex, contrastText, hexToLab, deltaE } from './color.js';
import { estimatePaper } from './detect.js';
import { openScan } from './scan.js';
import { createMatcher, averageColor } from './matcher.js';
import { MEDIA, PAPERS, onPaper, whiteBalance } from './paper.js';
import { loadState, saveState, sanitizeState, emptyState, uid, compareNumbers, nextNumber } from './store.js';
import { initImages, putImage, getImage, deleteImage, shrinkPhoto } from './images.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const sheet = $('#sheet');
const picker = $('#picker');
const ask = $('#ask');
const viewer = $('#viewer');
const scanDlg = $('#scan');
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
const ui = { tab: 'book', hideDone: false, bookView: 'legend', markerSort: 'hue', skipMarkers: false };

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
// Short message; optionally with an action button (e.g. «Скасувати»).
function toast(msg, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', el).onclick = () => { hide(); action.run(); };
  el.hidden = false;
  // A popover sits in the top layer, so the toast shows above open dialogs.
  if (el.showPopover) {
    try { el.hidePopover(); } catch { /* not shown */ }
    el.showPopover();
  }
  function hide() {
    el.hidden = true;
    try { el.hidePopover?.(); } catch { /* not shown */ }
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 5000 : 2600);
}

const activeBook = () => state.books.find((b) => b.id === state.activeBookId) || null;
const noNums = () => activeBook()?.kind === 'palette';
const markerLabel = (m) => m.code || m.name || m.hex;
const paperHex = (m, layers = 1) => onPaper([m], state.settings, layers);

// ---------- Claude: reads printed codes and legend numbers ----------
// The app finds swatches and colours itself; Claude only reads the small print
// (marker codes under the swatches, numbers next to legend patches).

let samplePromise = null;
function getSample() {
  if (!window.claude?.use) return Promise.resolve(null);
  samplePromise ||= Promise.resolve(window.claude.use('sample'))
    .then(async (s) => {
      if (!s) return null;
      try {
        const lim = await s.limits?.();
        if (lim && lim.images === false) return null;
      } catch { /* limits unknown: try anyway */ }
      return s;
    })
    .catch(() => null);
  return samplePromise;
}
let aiReady = false;
setTimeout(() => getSample().then((s) => { aiReady = Boolean(s); }), 0);

const TILES_PER_SHEET = 30;

// Cut each swatch with the print around it into a numbered tile; tiles go on
// "contact sheets" so a whole card is read in a few requests.
function contactSheets(image, scale, boxes, mode) {
  const sheets = [];
  const cols = 5, tw = 230, head = 30;
  for (let start = 0; start < boxes.length; start += TILES_PER_SHEET) {
    const part = boxes.slice(start, start + TILES_PER_SHEET);
    const crops = part.map((b) => {
      const x = b.point ? b.cx - 20 : b.x, y = b.point ? b.cy - 20 : b.y;
      const w = b.point ? 40 : b.w, h = b.point ? 40 : b.h;
      // Codes are printed under a swatch; legend numbers inside or beside the patch.
      const box = mode === 'swatches'
        ? { x: x - w * 0.3, y: y - h * 0.2, w: w * 1.6, h: h * 2.3 }
        : { x: x - w * 0.7, y: y - h * 0.7, w: w * 2.4, h: h * 2.4 };
      return { sx: box.x / scale, sy: box.y / scale, sw: box.w / scale, sh: box.h / scale,
        mark: { x: (x - box.x) / scale, y: (y - box.y) / scale, w: w / scale, h: h / scale } };
    });
    const th = Math.round(Math.min(260, Math.max(90, tw * (crops[0].sh / crops[0].sw)))) + head;
    const rows = Math.ceil(part.length / cols);
    const c = document.createElement('canvas');
    c.width = cols * tw;
    c.height = rows * th;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    crops.forEach((cr, i) => {
      const x = (i % cols) * tw, y = Math.floor(i / cols) * th;
      g.fillStyle = '#e9ecef';
      g.fillRect(x, y, tw, head);
      g.fillStyle = '#1c7ed6';
      g.font = 'bold 22px system-ui, sans-serif';
      g.fillText(`#${start + i + 1}`, x + 8, y + 23);
      const k = Math.min((tw - 6) / cr.sw, (th - head - 6) / cr.sh);
      g.drawImage(image, cr.sx, cr.sy, cr.sw, cr.sh, x + 3, y + head + 3, cr.sw * k, cr.sh * k);
      // Neighbouring patches show up in the tile too: frame the one to read.
      g.strokeStyle = '#e8590c';
      g.lineWidth = 3;
      g.strokeRect(x + 3 + cr.mark.x * k - 3, y + head + 3 + cr.mark.y * k - 3, cr.mark.w * k + 6, cr.mark.h * k + 6);
      g.lineWidth = 1;
      g.strokeStyle = '#adb5bd';
      g.strokeRect(x + 0.5, y + 0.5, tw - 1, th - 1);
    });
    sheets.push({ start, count: part.length, canvas: c });
  }
  return sheets;
}

const toBlob = (canvas) => new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88));

async function readLabels({ image, scale, boxes, mode }) {
  const sample = await getSample();
  if (!sample) throw Object.assign(new Error('unavailable'), { code: 'not_granted' });
  const what = mode === 'swatches'
    ? 'Each tile is cut from a photo of a marker colour chart: one colour swatch with its marker code printed under or next to it (for example "631", "R14", "BG3", "YR02"). A colour name in Chinese or another language may follow the code: ignore the name. Read the code of the swatch inside the orange frame, exactly as printed.'
    : 'Each tile is cut from a photo of a colouring book legend: colour patches (squares, diamonds or circles), each with its legend label printed inside the patch (often in white) or right next to it. The photo may be taken at an angle, so the label may be rotated or slanted. Read the label of the patch inside the orange frame: one or two digits, or a single letter (Hachette legends use 1–9, 0 and A–F), exactly as printed.';
  const out = new Array(boxes.length).fill('');
  for (const sh of contactSheets(image, scale, boxes, mode)) {
    const blob = await toBlob(sh.canvas);
    const prompt = `${what}
Every tile has a grey header with its tile number in blue ("#12"); that number is NOT what you read.
Tiles on this image: #${sh.start + 1} to #${sh.start + sh.count}.
Answer with JSON only: {"labels": {"<tile number>": "<text>"}}. Use "" when the print is not readable. Never guess.`;
    let value;
    if (sample.json) value = await sample.json(prompt, { images: [blob], modelTier: 'default' });
    else {
      const res = await sample(prompt, { images: [blob], modelTier: 'default' });
      value = JSON.parse((res.text.match(/\{[\s\S]*\}/) || ['{}'])[0]);
    }
    const labels = value?.labels || value || {};
    for (const [k, v] of Object.entries(labels)) {
      const n = parseInt(String(k).replace('#', ''), 10) - 1;
      if (n >= 0 && n < out.length && typeof v === 'string') out[n] = v.replace(/[^\p{L}\p{N}\-.]/gu, '').slice(0, 20);
    }
  }
  return out;
}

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

const GOOD = new Set(['perfect', 'great']);
function coverage(book, m) {
  const out = { good: 0, ok: 0, miss: [] };
  for (const item of book.items) {
    const { chosen } = m.resolve(item);
    if (!chosen) continue;
    if (GOOD.has(chosen.quality.level)) out.good++;
    else if (chosen.quality.level === 'ok') out.ok++;
    else out.miss.push({ item, chosen });
  }
  return out;
}

// First steps as a guide: one step open at a time, one main button in it.
function onboarding() {
  const s = state.settings;
  const nMarkers = state.markers.length;
  const done1 = s.setup || nMarkers > 0 || state.books.length > 0;
  const done2 = nMarkers > 0 || ui.skipMarkers;
  const current = !done1 ? 1 : !done2 ? 2 : 3;
  const paperName = (Object.values(PAPERS).find((p) => p.hex === s.paper)?.label || 'свій').toLowerCase();
  const custom = !Object.values(PAPERS).some((p) => p.hex === s.paper);
  const pct = Math.round(((current - 1) / 3) * 100);

  const bodies = {
    1: `<p class="wz-q">Чим малюєш?</p>
        <div class="choice-grid">${Object.entries(MEDIA)
          .map(([k, m]) => `<button class="choice ${s.medium === k ? 'on' : ''}" data-action="wz-medium" data-v="${k}" aria-pressed="${s.medium === k}">${esc(m.label)}</button>`)
          .join('')}</div>
        <p class="wz-q">Папір у книжці</p>
        <div class="choice-row">${Object.values(PAPERS)
          .map((p) => `<button class="paper ${s.paper === p.hex ? 'on' : ''}" data-action="wz-paper" data-hex="${p.hex}"><span class="paper-dot" style="background:${p.hex}"></span>${esc(p.label)}</button>`)
          .join('')}<button class="paper ${custom ? 'on' : ''}" data-action="wz-paper-custom"><span class="paper-dot" style="background:${custom ? s.paper : '#fff'}"></span>Свій</button></div>
        <button class="btn block" data-action="wz-next">Далі →</button>`,
    2: `<p class="muted">Сфотографуй картку з викрасками твоїх фломастерів — я сам знайду всі кольори${aiReady ? ' й прочитаю коди' : ''}. Можна кілька карток по черзі.</p>
        <button class="btn block" data-action="scan-markers">📷 Сфотографувати картку викрасок</button>
        <div class="wz-alt"><button class="btn ghost small" data-action="new-marker">＋ Додати вручну</button><button class="btn ghost small" data-action="wz-skip">Пізніше</button></div>`,
    3: `<p class="muted">Назви розмальовку — далі сфотографуєш сторінку з кольорами, і я підберу фломастери.</p>
        <input id="wz-title" type="text" maxlength="80" placeholder="напр. Hachette, том 11 — стор. 5" autocomplete="off">
        <button class="btn block" data-action="wz-create">Створити й додати кольори →</button>`,
  };
  const summary = {
    1: `${esc(MEDIA[s.medium].label)} · папір ${esc(paperName)}`,
    2: nMarkers ? `У наборі: ${nMarkers}` : 'Додаси пізніше',
    3: '',
  };
  const titles = { 1: 'Фломастери й папір', 2: 'Мій набір', 3: 'Перша розмальовка' };
  const step = (n) => {
    const st = n < current ? 'done' : n === current ? 'current' : 'todo';
    return `<li class="wz-step ${st}">
      <div class="wz-row">
        <span class="wz-n">${st === 'done' ? '✓' : n}</span>
        <div class="wz-title"><strong>${titles[n]}</strong>${st === 'done' ? `<span class="muted small">${summary[n]}</span>` : ''}</div>
        ${st === 'done' ? `<button class="link-btn" data-action="wz-edit" data-v="${n}">Змінити</button>` : ''}
      </div>
      ${st === 'current' ? `<div class="wz-body">${bodies[n]}</div>` : ''}
    </li>`;
  };
  return `
    <section class="wz-hero">
      <div class="wz-blobs" aria-hidden="true"><i></i><i></i><i></i></div>
      <h1>Розмальовка без вгадувань</h1>
      <p>Три кроки — і біля кожного номера буде твій фломастер.</p>
      <div class="wz-progress" role="progressbar" aria-valuenow="${current}" aria-valuemin="1" aria-valuemax="3" aria-label="Крок ${current} з 3"><span style="width:${pct}%"></span></div>
      <p class="wz-count">Крок ${current} з 3</p>
    </section>
    <ol class="wz">${[1, 2, 3].map(step).join('')}</ol>`;
}

function renderBook() {
  const book = activeBook();
  if (!book) return onboarding();

  const items = [...book.items].sort((a, b) => compareNumbers(a.number, b.number));
  const done = items.filter((i) => i.done).length;
  const pct = items.length ? Math.round((done / items.length) * 100) : 0;
  const options = state.books
    .map((b) => `<option value="${esc(b.id)}" ${b.id === book.id ? 'selected' : ''}>${esc(b.title)}</option>`)
    .join('');
  const noMarkers = state.markers.length
    ? ''
    : `<div class="banner">Додай свої маркери — тоді я зможу їх підібрати.
         <div class="step-actions"><button class="btn small" data-action="scan-markers">📷 Скан викрасок</button><button class="btn secondary small" data-action="tab" data-tab="markers">До набору</button></div></div>`;
  const pages = book.pages
    .map(
      (p, i) => `<button class="thumb" data-action="open-page" data-id="${esc(p.id)}" aria-label="Сторінка ${i + 1}">
        <img data-img="${esc(p.imageId)}" alt=""><span>${esc(p.title || `Стор. ${i + 1}`)}</span></button>`
    )
    .join('');
  const m = getMatcher();
  const cov = items.length && state.markers.length ? coverage(book, m) : null;

  const head = `
    <div class="book-head">
      <select data-action="switch-book" aria-label="Розмальовка">${options}</select>
      <button class="icon-btn" data-action="book-menu" aria-label="Дії з розмальовкою">✎</button>
    </div>
    <div class="progress">
      <div class="progress-bar"><span style="width:${pct}%"></span></div>
      <div class="progress-text"><span>Розмальовано ${done} з ${items.length}</span>${pct === 100 && items.length ? '<span>🎉 Готово!</span>' : ''}</div>
    </div>
    ${cov ? `<div class="cov">
      <span class="cov-chip good">✓ ${cov.good} добре</span>
      ${cov.ok ? `<span class="cov-chip ok">≈ ${cov.ok} близько</span>` : ''}
      ${cov.miss.length ? `<button class="cov-chip miss" data-action="missing">✗ ${cov.miss.length} бракує →</button>` : ''}
    </div>` : ''}
    <div class="pages">
      ${pages}
      <button class="thumb add" data-action="add-pages"><span class="plus">＋</span><span>Фото сторінки</span></button>
    </div>
    ${noMarkers}`;

  if (!items.length) {
    return `${head}
      <div class="cta">
        <div class="big pulse">📷</div>
        <h2>Додай кольори сторінки</h2>
        <p class="muted">Сфотографуй легенду з номерами (як у Hachette), смужку кольорів без номерів або готову розфарбовану картинку — я знайду кольори й підберу фломастери.</p>
        <button class="btn block" data-action="scan-legend">📷 Кольори з фото</button>
        <button class="btn ghost small" data-action="new-item">＋ Додати вручну</button>
      </div>`;
  }

  const tools = `
    <div class="legend-tools">
      <div class="seg-inline" role="tablist">
        <button role="tab" class="${ui.bookView === 'legend' ? 'on' : ''}" data-action="book-view" data-v="legend">Легенда</button>
        <button role="tab" class="${ui.bookView === 'paint' ? 'on' : ''}" data-action="book-view" data-v="paint">Малюю</button>
      </div>
      <label class="toggle"><input type="checkbox" data-action="hide-done" ${ui.hideDone ? 'checked' : ''}> без готових</label>
    </div>`;
  const visible = ui.hideDone ? items.filter((i) => !i.done) : items;
  const body = ui.bookView === 'paint' ? renderPaint(visible, m) : `<ul class="rows">${visible.map((item) => renderRow(item, m)).join('')}</ul>`;
  return `${head}${tools}${body}
    ${visible.length ? '' : '<div class="empty small-empty"><p>Усе розмальовано 🎉</p></div>'}
    <div class="fabs">
      <button class="fab secondary" data-action="scan-legend" aria-label="Розпізнати легенду">🔍</button>
      <button class="fab" data-action="new-item">${noNums() ? '＋ Колір' : '＋ Номер'}</button>
    </div>`;
}

function renderRow(item, m) {
  const { chosen, pinned } = m.resolve(item);
  const pen = chosen
    ? `${recipeSwatch(chosen)}
       <span class="pen-meta">
         <div class="pen-code">${recipeLabel(chosen)}${pinned ? '<span class="pin">📌</span>' : ''}</div>
         <span class="chip ${chosen.quality.level}">${chosen.quality.label}</span>
         ${chosen.kind === 'm' ? `<span class="hint">${esc(recipeHint(chosen))}</span>` : ''}
       </span>`
    : `<span class="muted small">немає маркерів</span>`;
  return `
    <li class="row ${item.done ? 'done' : ''}">
      <span class="num ${noNums() ? 'plain' : ''}" style="background:${item.hex};color:${contrastText(item.hex)}">${noNums() ? '' : esc(item.number)}</span>
      <button class="row-main" data-action="edit-item" data-id="${esc(item.id)}" aria-label="Номер ${esc(item.number)}">
        <span class="pen">${pen}</span>
      </button>
      <button class="check" data-action="toggle-done" data-id="${esc(item.id)}" aria-pressed="${item.done}" aria-label="Розмальовано">✓</button>
    </li>`;
}

// "Малюю": group the legend by the marker to pick up, lightest first —
// pick up one marker and colour all of its numbers.
function renderPaint(items, m) {
  const groups = new Map();
  for (const item of items) {
    const { chosen } = m.resolve(item);
    if (!chosen) continue;
    const key = chosen.kind === 'm' ? chosen.key : `1:${chosen.markers[0].id}`;
    if (!groups.has(key)) groups.set(key, { key, chosen, base: chosen.kind === 'm' ? chosen : null, items: [] });
    groups.get(key).items.push({ item, chosen });
  }
  if (!groups.size) return '<p class="muted">Додай маркери в набір, щоб побачити план.</p>';
  const L = (hex) => hexToLab(hex)[0];
  const list = [...groups.values()]
    .map((g) => {
      const mk = g.chosen.markers[0];
      const hex = g.base ? g.base.hex : paperHex(mk);
      const left = g.items.filter((x) => !x.item.done).length;
      return { ...g, hex, left, mk };
    })
    .sort((a, b) => (a.left === 0) - (b.left === 0) || L(b.hex) - L(a.hex));
  return `<ol class="paint">${list
    .map((g, idx) => {
      const title = g.base ? recipeLabel(g.base) : esc(markerLabel(g.mk));
      const sub = g.base ? esc(recipeHint(g.base)) : g.mk.name ? esc(g.mk.name) : '';
      const nums = g.items
        .sort((a, b) => compareNumbers(a.item.number, b.item.number))
        .map(({ item, chosen }) => `<button class="pnum ${item.done ? 'done' : ''}" data-action="toggle-done" data-id="${esc(item.id)}"
            aria-pressed="${item.done}" aria-label="${noNums() ? 'Колір' : `Номер ${esc(item.number)}`}" style="background:${item.hex};color:${contrastText(item.hex)}">${noNums() ? '' : esc(item.number)}${chosen.kind === '2' ? '<sup>×2</sup>' : ''}</button>`)
        .join('');
      return `<li class="pgroup ${g.left ? '' : 'finished'}">
        <div class="pg-head">
          <span class="pg-step">${idx + 1}</span>
          ${g.base ? recipeSwatch(g.base, 'lg') : `<span class="swatch lg" style="background:${g.hex}"></span>`}
          <div class="pg-title"><strong>${title}</strong>${sub ? `<span class="muted small">${sub}</span>` : ''}
            <span class="muted small">${g.left ? `лишилось ${g.left} з ${g.items.length}` : 'готово ✓'}</span></div>
          ${g.left ? `<button class="btn secondary small" data-action="group-done" data-ids="${esc(g.items.map((x) => x.item.id).join(','))}">усі ✓</button>` : ''}
        </div>
        <div class="pg-nums">${nums}</div>
      </li>`;
    })
    .join('')}</ol>
    <p class="muted small center">Порядок — від світлих до темних: так спиртові маркери не забруднюють один одного.</p>`;
}

function hueSort(a, b) {
  const la = hexToLab(paperHex(a)), lb = hexToLab(paperHex(b));
  const ca = Math.hypot(la[1], la[2]), cb = Math.hypot(lb[1], lb[2]);
  const grey = (c) => c < 10;
  if (grey(ca) !== grey(cb)) return grey(ca) ? 1 : -1;
  if (grey(ca)) return lb[0] - la[0];
  const ha = (Math.atan2(la[2], la[1]) * 180) / Math.PI;
  const hb = (Math.atan2(lb[2], lb[1]) * 180) / Math.PI;
  const norm = (h) => (h + 360 - 20) % 360; // start from reds
  return norm(ha) - norm(hb) || lb[0] - la[0];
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
      <div class="cta">
        <div class="big">🎨</div>
        <h2>Мій набір</h2>
        <p class="muted">Розмалюй на папері книжки по маленькому квадратику кожним маркером, підпиши коди й сфотографуй — я сам знайду всі кольори.</p>
        <button class="btn" data-action="scan-markers">📷 Скан викрасок</button>
        <button class="btn secondary" data-action="new-marker">＋ Додати маркер вручну</button>
      </div>`;
  }
  const sorted = [...state.markers].sort(ui.markerSort === 'code' ? (a, b) => compareNumbers(markerLabel(a), markerLabel(b)) : hueSort);
  const cards = sorted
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
    <div class="section-head">
      <h1>Мій набір <span class="count">${state.markers.length}</span></h1>
      <div class="seg-inline" role="group" aria-label="Сортування">
        <button class="${ui.markerSort !== 'code' ? 'on' : ''}" data-action="marker-sort" data-v="hue">за кольором</button>
        <button class="${ui.markerSort === 'code' ? 'on' : ''}" data-action="marker-sort" data-v="code">за кодом</button>
      </div>
    </div>
    <p class="muted small">Великий кружок — як ляже на папір, маленький — колір за кодом.</p>
    <div class="grid">${cards}</div>
    <div class="fabs">
      <button class="fab secondary" data-action="scan-markers" aria-label="Скан викрасок">📷</button>
      <button class="fab" data-action="new-marker">＋ Маркер</button>
    </div>`;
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
        if (action === 'delete') {
          const before = JSON.stringify({ markers: state.markers, books: state.books });
          state.markers = state.markers.filter((m) => m.id !== draft.id);
          state.books.forEach((b) => b.items.forEach((i) => i.pick?.includes(draft.id) && (i.pick = null)));
          closeSheet();
          commit();
          toast(`Маркер ${markerLabel(draft)} видалено`, {
            label: 'Скасувати',
            run: () => { Object.assign(state, JSON.parse(before)); commit(); },
          });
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
      `<div class="sheet-head"><h2>${book.kind === 'palette' ? (isNew ? 'Новий колір' : 'Колір') : isNew ? 'Новий номер' : `Номер ${esc(draft.number)}`}</h2>
         <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
       ${book.kind === 'palette' ? '' : `<div class="field"><label for="i-num">Номер у легенді</label>
         <input id="i-num" type="text" inputmode="numeric" maxlength="12" value="${esc(draft.number)}"></div>`}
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
        if (action === 'delete') {
          const idx = book.items.findIndex((i) => i.id === draft.id);
          const removed = book.items[idx];
          book.items.splice(idx, 1);
          closeSheet();
          commit();
          toast(`Номер ${draft.number} видалено`, { label: 'Скасувати', run: () => { book.items.splice(idx, 0, removed); commit(); } });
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
  const book = { id: uid(), title, kind: 'numbers', pages: [], items: [] };
  state.books.push(book);
  state.activeBookId = book.id;
  ui.tab = 'book';
  commit();
}

// ---------- Automatic scans ----------

async function addPhotoToBook(book, blob) {
  try {
    const small = await shrinkPhoto(blob);
    const imageId = uid();
    await putImage(imageId, small);
    book.pages.push({ id: uid(), imageId, title: '' });
  } catch { /* keep going without the photo */ }
}

async function scanLegend(imageId, extra = {}) {
  const book = activeBook();
  if (!book) return newBook();
  const res = await openScan({
    dialog: scanDlg, fileInput: photoInput, mode: 'legend', pages: book.pages,
    kind: extra.kind || (book.kind === 'palette' ? 'strip' : 'numbers'), initialBlob: extra.blob,
    startNumber: parseInt(nextNumber(book.items), 10), paperHex: state.settings.paper,
    getImage, toast, initialImageId: imageId, readLabels: aiReady ? readLabels : null,
  });
  if (!res) return;
  let added = 0, updated = 0;
  if (res.kind !== 'numbers') {
    // No numbers in the book: the colours are kept in order, numbered quietly.
    if (!book.items.length) book.kind = 'palette';
    for (const { hex } of res.items) {
      if (book.items.some((i) => i.hex === hex)) continue;
      book.items.push({ id: uid(), number: nextNumber(book.items), hex, pick: null, done: false });
      added++;
    }
  } else {
    if (!book.items.length) book.kind = 'numbers';
    for (const { label, hex } of res.items) {
      const existing = book.items.find((i) => i.number === label);
      if (existing) { existing.hex = hex; existing.pick = null; updated++; }
      else { book.items.push({ id: uid(), number: label, hex, pick: null, done: false }); added++; }
    }
  }
  if (res.photo) await addPhotoToBook(book, res.photo);
  ui.tab = 'book';
  ui.bookView = 'legend';
  commit();
  toast(res.kind === 'numbers'
    ? `Додано номерів: ${added}${updated ? `, оновлено: ${updated}` : ''}. Звір номери з книжкою.`
    : `Додано кольорів: ${added}. Біля кожного — твій маркер.`);
}

async function scanMarkers() {
  const res = await openScan({
    dialog: scanDlg, fileInput: photoInput, mode: 'swatches', pages: [],
    paperHex: state.settings.paper, getImage, toast, readLabels: aiReady ? readLabels : null,
  });
  if (!res) return;
  if (res.redirect === 'picture' || res.redirect === 'numbers') {
    // A coloured picture or a numbered legend came into the swatch scan: its
    // colours go to a colouring book (the open one if it is still empty,
    // otherwise a new one).
    const picture = res.redirect === 'picture';
    let book = activeBook();
    if (!book || book.items.length) {
      const title = picture
        ? await askText('Нова розмальовка', `Розмальовка ${state.books.length + 1}`, 'Назва картинки, напр. «Лотсо, стор. 43»')
        : await askText('Нова розмальовка', `Hachette, том ${state.books.length + 1}`, 'Назва книжки, напр. «Hachette, том 11»');
      if (!title) return;
      book = { id: uid(), title, kind: picture ? 'palette' : 'numbers', pages: [], items: [] };
      state.books.push(book);
      state.activeBookId = book.id;
      commit();
    }
    return scanLegend(null, { blob: res.blob, kind: res.redirect });
  }
  const start = state.markers.length;
  res.items.forEach(({ label, hex }, i) =>
    state.markers.push({ id: uid(), code: label, name: label ? '' : `Викраска ${start + i + 1}`, hex, source: 'swatch' })
  );
  // During the first steps go back to the guide, otherwise show the set.
  ui.tab = state.books.length ? 'markers' : 'book';
  commit();
  toast(`Додано маркерів: ${res.items.length}. Код можна змінити, торкнувшись маркера.`);
}

function missingSheet() {
  const book = activeBook();
  const { miss } = coverage(book, getMatcher());
  openSheet(
    `<div class="sheet-head"><h2>Чого бракує</h2>
       <button class="icon-btn" data-action="close" aria-label="Закрити">✕</button></div>
     <p class="muted small">Для цих номерів у наборі немає досить близького маркера. Можна закріпити найкращий варіант вручну або пошукати маркер такого кольору.</p>
     <ul class="alts">${miss
       .map(({ item, chosen }) => `<li><button class="alt" data-action="open-item" data-id="${esc(item.id)}">
          <span class="num sm" style="background:${item.hex};color:${contrastText(item.hex)}">${esc(item.number)}</span>
          <span class="grow"><strong>Потрібен: ${item.hex}</strong><br>
            <span class="muted small">найближче: ${recipeLabel(chosen)} · ΔE ${chosen.dE.toFixed(1)}</span></span>
          ${recipeSwatch(chosen)}</button></li>`)
       .join('')}</ul>`,
    (action, btn) => {
      if (action === 'close') return closeSheet();
      if (action === 'open-item') { closeSheet(); itemSheet(book.items.find((i) => i.id === btn.dataset.id)); }
    }
  );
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
      <button class="icon-btn" data-v="probe" aria-label="Який фломастер тут?" title="Який фломастер тут?">🎯</button>
      <button class="icon-btn" data-v="scan" aria-label="Кольори з цього фото">🔍</button>
      <button class="icon-btn" data-v="rename" aria-label="Перейменувати">✎</button>
      <button class="icon-btn" data-v="delete" aria-label="Видалити фото">🗑</button>
    </div>
    <div class="viewer-scroll">${url ? `<div class="vs-wrap"><img src="${url}" alt=""><span class="probe-dot" hidden></span></div>` : '<p class="muted">Фото недоступне в цьому перегляді.</p>'}</div>
    <div class="probe-card" hidden aria-live="polite"></div>`;
  const img = $('.viewer-scroll img', viewer);
  const wrap = $('.vs-wrap', viewer);
  let probing = false;
  let probe = null; // pixels of the photo, analysed once
  const ensureProbe = () => {
    if (probe || !img?.naturalWidth) return probe;
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, c.width, c.height);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    probe = { data, w: c.width, h: c.height, paper: estimatePaper(data, c.width, c.height) };
    return probe;
  };
  img?.addEventListener('click', (e) => {
    if (!probing) return;
    const pr = ensureProbe();
    if (!pr) return;
    const r = img.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    const cx = Math.round(fx * pr.w), cy = Math.round(fy * pr.h), rad = Math.max(2, Math.round(pr.w / 250));
    const acc = [0, 0, 0];
    let n = 0;
    for (let y = Math.max(0, cy - rad); y <= Math.min(pr.h - 1, cy + rad); y++) {
      for (let x = Math.max(0, cx - rad); x <= Math.min(pr.w - 1, cx + rad); x++) {
        const i = (y * pr.w + x) * 4;
        acc[0] += pr.data[i]; acc[1] += pr.data[i + 1]; acc[2] += pr.data[i + 2]; n++;
      }
    }
    const hex = whiteBalance(acc.map((v) => v / n), pr.paper, state.settings.paper);
    const dot = $('.probe-dot', viewer);
    dot.hidden = false;
    dot.style.left = `${fx * 100}%`;
    dot.style.top = `${fy * 100}%`;
    dot.style.background = hex;
    dot.classList.remove('pop');
    void dot.offsetWidth;
    dot.classList.add('pop');
    const card = $('.probe-card', viewer);
    const best = state.markers.length ? getMatcher().match(hex).best : null;
    // The legend colour this spot is closest to, if any is close.
    let near = null, nd = 12;
    for (const it of book.items) { const d = deltaE(it.hex, hex); if (d < nd) { nd = d; near = it; } }
    card.innerHTML = `
      <span class="swatch lg" style="background:${hex}"></span>
      <span class="grow">${best ? `<strong>${recipeLabel(best)}</strong> <span class="chip ${best.quality.level}">${best.quality.label}</span>` : '<strong>Набір порожній</strong>'}
        <br><span class="muted small">${near ? (book.kind === 'palette' ? 'є серед кольорів сторінки' : `схоже на № ${esc(near.number)}`) : 'цього кольору ще немає серед кольорів сторінки'}</span></span>
      ${best ? recipeSwatch(best, 'lg') : ''}
      ${near ? '' : `<button class="btn small" data-v="probe-add" data-hex="${hex}">＋</button>`}`;
    card.hidden = false;
    navigator.vibrate?.(8);
  });
  viewer.onclick = async (e) => {
    const a = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'close') viewer.close();
    if (a === 'in' || a === 'out') {
      zoom = Math.max(1, Math.min(5, zoom * (a === 'in' ? 1.5 : 1 / 1.5)));
      if (wrap) wrap.style.width = `${zoom * 100}%`;
    }
    if (a === 'probe') {
      probing = !probing;
      e.target.closest('[data-v]').classList.toggle('on', probing);
      viewer.classList.toggle('probing', probing);
      if (probing) toast('Торкнись будь-якого місця на фото — покажу, яким фломастером його малювати');
      else { $('.probe-card', viewer).hidden = true; $('.probe-dot', viewer).hidden = true; }
    }
    if (a === 'probe-add') {
      const hex = e.target.closest('[data-v]').dataset.hex;
      book.items.push({ id: uid(), number: nextNumber(book.items), hex, pick: null, done: false });
      commit();
      $('.probe-card', viewer).hidden = true;
      toast(book.kind === 'palette' ? 'Колір додано' : `Додано як № ${book.items[book.items.length - 1].number} — номер можна змінити`);
    }
    if (a === 'scan') {
      viewer.close();
      return scanLegend(page.imageId);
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
        // Automatic white balance from the paper; a tap on white paper overrides it.
        white = estimatePaper(image, canvas.width, canvas.height);
        wbLabel.textContent = 'баланс білого: авто ✓';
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
     <button class="btn secondary" data-action="import-text">Відновити з тексту</button>
     <button class="btn danger wipe" data-action="wipe">🗑 Почати з нуля — видалити всі дані</button>`,
    async (action) => {
      if (action === 'close') return closeSheet();
      if (action === 'wipe') {
        closeSheet();
        const n = `маркерів: ${state.markers.length}, розмальовок: ${state.books.length}`;
        if (!(await askConfirm(`Видалити все (${n}) разом із фото сторінок? Повернути можна лише з резервної копії.`, 'Видалити все'))) return;
        state.books.forEach((b) => b.pages.forEach((p) => deleteImage(p.imageId)));
        state = emptyState();
        ui.tab = 'book';
        commit();
        toast('Усі дані видалено — можна починати знову');
        return;
      }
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
  if ([sheet, picker, ask, viewer, scanDlg].some((d) => d.contains(e.target))) return;
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  const book = activeBook();
  switch (action) {
    case 'wz-medium': state.settings.medium = btn.dataset.v; commit(); break;
    case 'wz-paper': state.settings.paper = btn.dataset.hex; commit(); break;
    case 'wz-paper-custom':
      pickColor(state.settings.paper, { title: 'Колір паперу' }).then((res) => { if (res) { state.settings.paper = res.hex; commit(); } });
      break;
    case 'wz-next': state.settings.setup = true; commit(); break;
    case 'wz-skip': ui.skipMarkers = true; render(); break;
    case 'wz-edit':
      if (btn.dataset.v === '1') { state.settings.setup = false; commit(); }
      else { ui.tab = 'markers'; render(); }
      break;
    case 'wz-create': {
      const title = ($('#wz-title')?.value || '').trim() || 'Моя розмальовка';
      const nb = { id: uid(), title: title.slice(0, 80), kind: 'numbers', pages: [], items: [] };
      state.settings.setup = true;
      state.books.push(nb);
      state.activeBookId = nb.id;
      ui.tab = 'book';
      commit();
      scanLegend();
      break;
    }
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
      try { if (item.done) navigator.vibrate?.(12); } catch { /* no haptics */ }
      commit();
      break;
    }
    case 'new-marker': markerSheet(null); break;
    case 'scan-legend': scanLegend(); break;
    case 'scan-markers': scanMarkers(); break;
    case 'missing': missingSheet(); break;
    case 'book-view': ui.bookView = btn.dataset.v; render(); break;
    case 'marker-sort': ui.markerSort = btn.dataset.v; render(); break;
    case 'group-done': {
      const ids = new Set(btn.dataset.ids.split(','));
      const changed = book.items.filter((i) => ids.has(i.id) && !i.done);
      changed.forEach((i) => (i.done = true));
      commit();
      toast(`Відмічено: ${changed.length}`, { label: 'Скасувати', run: () => { changed.forEach((i) => (i.done = false)); commit(); } });
      break;
    }
    case 'edit-marker': markerSheet(state.markers.find((m) => m.id === id)); break;
  }
});

document.addEventListener('change', (e) => {
  if ([sheet, picker, ask, viewer, scanDlg].some((d) => d.contains(e.target))) return;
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
