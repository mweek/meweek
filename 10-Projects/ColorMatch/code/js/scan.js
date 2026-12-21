// Full-screen "scan" flow: open a photo, find the colours automatically, let
// the person fix the result, then hand back [{label, hex}] in order.
//   mode 'swatches' → a marker swatch card / sheet; labels are marker codes
//   mode 'legend'   → a colouring page; kind says what the photo shows:
//       'numbers' — a legend of colour patches with numbers (auto-numbered)
//       'strip'   — colour patches without numbers (a palette strip)
//       'picture' — a coloured picture: its colours are grouped automatically
// Optional readLabels() reads the printed codes/numbers (Claude with images).

import { detectSwatches, extractPalette } from './detect.js';
import { whiteBalance } from './paper.js';
import { contrastText } from './color.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MAX = 1400; // analysis size, long side: small swatches on a full card stay big enough
const reduceMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const KINDS = {
  numbers: { icon: '🔢', title: 'Легенда з номерами', text: 'Кольорові кружечки чи квадратики з цифрами (як у Hachette)' },
  strip: { icon: '🎨', title: 'Кольори без номерів', text: 'Рядок чи стовпчик кольорів біля картинки' },
  picture: { icon: '🖼', title: 'Кольорова картинка', text: 'Готовий розфарбований зразок — візьму з нього всі кольори' },
};

export function openScan(opts) {
  const { dialog, fileInput, mode, pages = [], startNumber = 1, paperHex, getImage, toast, initialImageId, readLabels } = opts;
  return new Promise((resolve) => {
    const legend = mode === 'legend';
    let kind = legend ? opts.kind || 'numbers' : 'swatches';
    let img = null; // { data, w, h, scale }
    let found = [];
    let excluded = new Set();
    let labels = [];
    let order = 'rows';
    let rect = null;
    let selecting = false;
    let start = startNumber;
    let count = 20; // colours to look for in a picture (near shades merge after)
    let settled = false;
    let photo = null; // a new photo (not one of the book's pages) to keep
    let detection = { paper: [255, 255, 255] };
    let base = null;
    let anim = 0;
    let view = null; // the part of the photo on screen: zoomed to what was found
    let lastBlob = null; // the photo on screen, to hand over as a picture
    let userKind = false; // the person picked the kind for this photo themselves
    let pictureHint = false; // a coloured picture was opened in the swatch scan
    let legendHint = false; // a numbered legend (a row of patches) was opened in the swatch scan
    const finish = (v) => {
      if (settled) return;
      settled = true;
      cancelAnimationFrame(anim);
      if (dialog.open) dialog.close();
      resolve(v);
    };
    const numbered = () => kind === 'numbers';
    const isPicture = () => kind === 'picture';

    const kindCards = () =>
      Object.entries(KINDS)
        .map(([k, v]) => `<button class="kind ${k === kind ? 'on' : ''}" data-s="kind" data-k="${k}" aria-pressed="${k === kind}">
          <span class="kind-icon">${v.icon}</span><span><strong>${v.title}</strong><span class="muted small">${v.text}</span></span></button>`)
        .join('');

    dialog.innerHTML = `
      <div class="scan">
        <div class="viewer-bar">
          <button class="icon-btn" data-s="close" aria-label="Закрити">✕</button>
          <strong>${legend ? 'Кольори розмальовки' : 'Скан викрасок'}</strong>
        </div>
        <div class="scan-body">
          <div class="scan-source">
            ${legend
              ? `<p class="lead">Що на фото?</p><div class="kinds">${kindCards()}</div>`
              : `<div class="scan-hint"><span class="big">🖍</span><p>Сфотографуй картку з викрасками (як у GuangNa) або аркуш, де ти сама зробила викраски. Я знайду кожен колір, а коди можу прочитати сам.</p></div>`}
            ${pages.length ? `<p class="muted small">Взяти з доданих фото:</p><div class="pages small-pages">${pages.map((p, i) => `<button class="thumb" data-s="page" data-img="${esc(p.imageId)}"><img data-img="${esc(p.imageId)}" alt=""><span>${esc(p.title || `Стор. ${i + 1}`)}</span></button>`).join('')}</div>` : ''}
            <button class="btn block big-btn" data-s="photo">📷 ${pages.length ? 'Нове фото' : 'Сфотографувати'}</button>
            <p class="muted small center">Порада: денне світло, без тіні, телефон рівно над аркушем.</p>
          </div>
          <div class="scan-work" hidden>
            <div class="scan-tools" id="s-tools"></div>
            <div class="scan-canvas"><canvas id="s-canvas"></canvas><div class="scan-busy" hidden><span class="spinner"></span>Шукаю кольори…</div></div>
            <p class="small muted" id="s-status" aria-live="polite"></p>
            <div class="scan-note" id="s-note" hidden><p>Схоже, це кольорова картинка, а не картка викрасок.</p>
              <button class="btn block" data-s="as-picture">🖼 Взяти всі її кольори для розмальовки</button></div>
            <div class="scan-note" id="s-note-legend" hidden><p>Схоже, це легенда розмальовки (ряд кольорів з номерами), а не картка викрасок.</p>
              <button class="btn block" data-s="as-legend">🔢 Додати як легенду розмальовки</button></div>
            <ul class="scan-grid" id="s-list"></ul>
          </div>
        </div>
        <div class="scan-foot" hidden>
          <button class="btn block" data-s="done" id="s-done"></button>
        </div>
      </div>`;

    dialog.querySelectorAll('img[data-img]').forEach(async (el) => {
      const blob = await getImage(el.dataset.img);
      if (blob) el.src = URL.createObjectURL(blob);
    });

    const canvas = $('#s-canvas', dialog);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const hexOf = (s) => whiteBalance(s.raw, s.white || detection.paper, paperHex);

    function tools() {
      const t = $('#s-tools', dialog);
      const ai = readLabels && !isPicture() && kind !== 'strip'
        ? `<button class="btn small ai" data-s="ai">✨ ${legend ? 'Прочитати номери' : 'Прочитати коди'}</button>` : '';
      t.innerHTML = `
        ${legend ? `<div class="seg-inline kinds-mini" role="group" aria-label="Що на фото">${Object.entries(KINDS)
          .map(([k, v]) => `<button class="${k === kind ? 'on' : ''}" data-s="kind" data-k="${k}" aria-label="${v.title}">${v.icon}</button>`).join('')}</div>` : ''}
        ${ai}
        <button class="btn secondary small ${selecting ? 'on' : ''}" data-s="area">✂ Область</button>
        ${isPicture()
          ? `<div class="stepper" role="group" aria-label="Скільки кольорів"><button class="icon-btn sm" data-s="fewer" aria-label="Менше кольорів">−</button><span>${count}</span><button class="icon-btn sm" data-s="more" aria-label="Більше кольорів">＋</button></div>`
          : `<div class="seg-inline" role="group" aria-label="Порядок"><button class="${order === 'rows' ? 'on' : ''}" data-s="rows">рядками</button><button class="${order === 'columns' ? 'on' : ''}" data-s="columns">стовпцями</button></div>`}
        ${numbered() ? `<label class="small muted start">з №<input type="number" id="s-start" min="0" value="${start}"></label>` : ''}`;
    }

    function run() {
      const busy = $('.scan-busy', dialog);
      busy.hidden = false;
      // Let the "searching" state paint before the heavy work.
      setTimeout(() => {
        if (isPicture()) {
          legendHint = false;
          const pal = extractPalette(img.data, img.w, img.h, { rect, count });
          detection = { paper: pal.paper };
          found = pal.colors.map((c) => ({ ...c, cx: c.x, cy: c.y, point: true, white: pal.paper }));
        } else {
          detection = detectSwatches(img.data, img.w, img.h, { mode: legend ? 'legend' : 'swatches', rect, order });
          found = detection.swatches;
          // The app tells by itself that the photo is a coloured picture.
          const picture = detection.picture && found.length < 4 && !rect;
          pictureHint = picture && !legend;
          // A row (or a few rows) of patches at any angle, not a card grid: a legend.
          legendHint = !legend && !picture && !rect && detection.layout === 'lines' && found.length >= 4 && found.length <= 40;
          if (picture && legend && !userKind) {
            kind = 'picture';
            const pal = extractPalette(img.data, img.w, img.h, { rect, count });
            detection = { paper: pal.paper };
            found = pal.colors.map((c) => ({ ...c, cx: c.x, cy: c.y, point: true, white: pal.paper }));
            toast('Це кольорова картинка — беру всі її кольори');
          }
        }
        excluded = new Set();
        labels = found.map((_, i) => (numbered() ? String(start + i) : ''));
        fitView();
        busy.hidden = true;
        tools();
        reveal();
        list();
      }, 30);
    }

    // Zoom to the found colours (with a margin), so small swatches are visible.
    function fitView() {
      view = null;
      if (found.length >= 4 && !rect && !found.some((s) => s.point)) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const s of found) {
          const w = s.point ? 0 : s.w, h = s.point ? 0 : s.h;
          x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + w); y1 = Math.max(y1, s.y + h);
        }
        const mx = Math.max(24, (x1 - x0) * 0.06), my = Math.max(24, (y1 - y0) * 0.1);
        x0 = Math.max(0, x0 - mx); y0 = Math.max(0, y0 - my);
        x1 = Math.min(img.w, x1 + mx); y1 = Math.min(img.h, y1 + my);
        if ((x1 - x0) * (y1 - y0) < img.w * img.h * 0.75) view = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      const v = view || { w: img.w, h: img.h };
      canvas.width = Math.round(v.w);
      canvas.height = Math.round(v.h);
    }

    function kept() {
      return found.map((s, i) => ({ s, i })).filter(({ i }) => !excluded.has(i));
    }

    function renumber() {
      if (!numbered()) return;
      let n = start;
      found.forEach((_, i) => { if (!excluded.has(i)) labels[i] = String(n++); });
    }

    // Boxes appear one after another: shows the work and where to look.
    function reveal() {
      cancelAnimationFrame(anim);
      if (reduceMotion() || !found.length) return draw();
      const t0 = performance.now();
      const dur = Math.min(900, 250 + found.length * 6);
      const tick = (t) => {
        const k = Math.min(1, (t - t0) / dur);
        draw(null, Math.ceil(found.length * k));
        if (k < 1) anim = requestAnimationFrame(tick);
      };
      anim = requestAnimationFrame(tick);
    }

    function draw(tempRect, upto = found.length) {
      const vx = view ? view.x : 0, vy = view ? view.y : 0, vw = view ? view.w : img.w;
      ctx.setTransform(1, 0, 0, 1, -vx, -vy);
      ctx.drawImage(base, 0, 0, img.w, img.h);
      const r = tempRect || rect;
      if (r) {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.beginPath();
        ctx.rect(0, 0, img.w, img.h);
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill('evenodd');
        ctx.strokeStyle = '#fff';
        ctx.setLineDash([8, 5]);
        ctx.lineWidth = 3;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      }
      if (tempRect) return ctx.setTransform(1, 0, 0, 1, 0, 0);
      const fs = Math.max(12, Math.round(vw / 45));
      const lw = Math.max(2, vw / 300);
      ctx.font = `800 ${fs}px Nunito, system-ui, sans-serif`;
      for (let i = 0; i < upto; i++) {
        const s = found[i];
        const off = excluded.has(i);
        ctx.lineWidth = lw;
        ctx.setLineDash(off ? [5, 4] : []);
        ctx.strokeStyle = off ? 'rgba(255,255,255,0.75)' : '#d6336c';
        if (s.point) {
          const rad = Math.max(10, vw / 40);
          ctx.beginPath();
          ctx.arc(s.cx, s.cy, rad, 0, Math.PI * 2);
          ctx.fillStyle = off ? 'rgba(0,0,0,0.35)' : hexOf(s);
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = lw * 1.6;
          ctx.stroke();
          if (!off) {
            ctx.fillStyle = contrastText(hexOf(s));
            const txt = String(i + 1);
            ctx.fillText(txt, s.cx - ctx.measureText(txt).width / 2, s.cy + fs * 0.35);
          }
          continue;
        }
        ctx.strokeRect(s.x - 2, s.y - 2, s.w + 4, s.h + 4);
        if (off) {
          ctx.beginPath();
          ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + s.w, s.y + s.h);
          ctx.moveTo(s.x + s.w, s.y); ctx.lineTo(s.x, s.y + s.h);
          ctx.stroke();
          continue;
        }
        // On a dense card the labels would hide the colours: codes are in the tiles below.
        const text = found.length > 40 ? '' : numbered() ? labels[i] || '?' : labels[i] || String(i + 1);
        if (!text) continue;
        // Small swatches get a small label, so the colour stays visible.
        const lf = Math.round(Math.min(fs, Math.max(9, (s.w + 4) / (0.62 * Math.max(2, text.length)))));
        ctx.font = `800 ${lf}px Nunito, system-ui, sans-serif`;
        const tw = ctx.measureText(text).width + 6;
        ctx.fillStyle = 'rgba(214,51,108,0.9)';
        ctx.fillRect(s.x - 2, s.y - lf - 5, tw, lf + 3);
        ctx.fillStyle = '#fff';
        ctx.fillText(text, s.x + 1, s.y - 4);
        ctx.font = `800 ${fs}px Nunito, system-ui, sans-serif`;
      }
      ctx.setLineDash([]);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    function list() {
      const k = kept();
      const nothing = isPicture()
        ? 'Кольорів не знайдено. Спробуй виділити саму картинку.'
        : 'Нічого не знайдено. Виділи область з кольорами або зроби фото рівніше й світліше.';
      const tip = isPicture()
        ? 'Торкнись кружечка, щоб прибрати колір, або будь-якого місця картинки, щоб додати його колір. Є легенда з номерами (як у Hachette)? Її фото дасть точні кольори — режим 🔢.'
        : `Торкнись зайвого, щоб прибрати.${legend ? '' : readLabels ? ' Коди — «✨ Прочитати коди» або вручну.' : ' Впиши коди маркерів.'}`;
      $('#s-status', dialog).textContent = found.length ? `Знайдено: ${found.length}. ${tip}` : nothing;
      $('#s-note', dialog).hidden = !pictureHint;
      $('#s-note-legend', dialog).hidden = !legendHint;
      $('#s-list', dialog).innerHTML = found
        .map((s, i) => {
          const hex = hexOf(s);
          const off = excluded.has(i);
          const field = numbered()
            ? `<input type="text" data-i="${i}" maxlength="12" value="${esc(labels[i])}" inputmode="numeric" aria-label="Номер">`
            : legend
              ? `<span class="tile-n">${isPicture() ? `${Math.round((s.share || 0) * 100)}%` : i + 1}</span>`
              : `<input type="text" data-i="${i}" maxlength="20" value="${esc(labels[i])}" placeholder="код" aria-label="Код маркера ${i + 1}">`;
          return `<li class="tile ${off ? 'off' : ''}" style="--d:${Math.min(i, 40) * 12}ms">
            <button class="tile-sw" data-s="toggle" data-i="${i}" style="background:${hex};color:${contrastText(hex)}" aria-label="${off ? 'Повернути' : 'Прибрати'}">${off ? '↺' : ''}</button>
            ${field}
          </li>`;
        })
        .join('');
      const done = $('#s-done', dialog);
      done.textContent = legend ? `Додати кольори: ${k.length}` : `Додати маркери: ${k.length}`;
      done.disabled = !k.length;
    }

    async function load(blob) {
      const url = URL.createObjectURL(blob);
      try {
        const im = await new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => res(i);
          i.onerror = rej;
          i.src = url;
        });
        const scale = Math.min(1, MAX / Math.max(im.naturalWidth, im.naturalHeight));
        canvas.width = Math.round(im.naturalWidth * scale);
        canvas.height = Math.round(im.naturalHeight * scale);
        ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        base = im;
        lastBlob = blob;
        userKind = false;
        img = { data, w: canvas.width, h: canvas.height, scale };
        view = null;
        rect = null;
        $('.scan-source', dialog).hidden = true;
        $('.scan-work', dialog).hidden = false;
        $('.scan-foot', dialog).hidden = false;
        tools();
        run();
      } catch {
        toast('Не вдалося відкрити фото');
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    }

    // Average colour under a fingertip, for adding a colour of a picture by hand.
    function pickAt(x, y) {
      const r = Math.max(2, Math.round(img.w / 300));
      const acc = [0, 0, 0];
      let n = 0;
      for (let yy = Math.max(0, Math.round(y) - r); yy <= Math.min(img.h - 1, Math.round(y) + r); yy++) {
        for (let xx = Math.max(0, Math.round(x) - r); xx <= Math.min(img.w - 1, Math.round(x) + r); xx++) {
          const i = (yy * img.w + xx) * 4;
          acc[0] += img.data[i]; acc[1] += img.data[i + 1]; acc[2] += img.data[i + 2]; n++;
        }
      }
      return acc.map((v) => Math.round(v / n));
    }

    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: (view ? view.x : 0) + ((e.clientX - r.left) / r.width) * canvas.width, y: (view ? view.y : 0) + ((e.clientY - r.top) / r.height) * canvas.height };
    };
    let drag = null;
    canvas.onpointerdown = (e) => {
      if (!img || !selecting) return;
      drag = pos(e);
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (!drag) return;
      const p = pos(e);
      draw({ x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) });
    };
    canvas.onpointerup = (e) => {
      if (!img) return;
      const p = pos(e);
      if (drag) {
        const r = { x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) };
        drag = null;
        selecting = false;
        rect = r.w > 12 && r.h > 12 ? r : null;
        run();
        return;
      }
      const reach = isPicture() ? Math.max(14, (view ? view.w : img.w) / 30) : 4;
      const hit = found.findIndex((s) =>
        s.point ? Math.hypot(p.x - s.cx, p.y - s.cy) < reach : p.x >= s.x - reach && p.x <= s.x + s.w + reach && p.y >= s.y - reach && p.y <= s.y + s.h + reach
      );
      if (hit >= 0) return toggle(hit);
      if (isPicture()) {
        const raw = pickAt(p.x, p.y);
        found.push({ raw, white: detection.paper, share: 0, x: p.x, y: p.y, cx: p.x, cy: p.y, point: true });
        labels.push('');
        draw();
        list();
        navigator.vibrate?.(8);
      }
    };

    function toggle(i) {
      if (excluded.has(i)) excluded.delete(i);
      else excluded.add(i);
      navigator.vibrate?.(8);
      renumber();
      draw();
      list();
    }

    async function ai(btn) {
      const k = kept();
      if (!k.length) return;
      btn.disabled = true;
      btn.classList.add('loading');
      const what = legend ? 'номери' : 'коди';
      btn.textContent = `✨ Читаю ${what}…`;
      try {
        const res = await readLabels({ image: base, scale: img.scale, boxes: k.map(({ s }) => s), mode });
        let n = 0;
        k.forEach(({ i }, idx) => {
          const v = (res[idx] || '').trim();
          if (v) { labels[i] = v; n++; }
        });
        draw();
        list();
        toast(n ? `Прочитано ${what}: ${n} з ${k.length}. Перевір сумнівні.` : `Не вдалося прочитати ${what} — впиши вручну`);
      } catch (err) {
        toast(err?.code === 'not_granted' ? 'Claude недоступний у цьому перегляді' : err?.code === 'rate_limited' ? 'Забагато запитів — спробуй за хвилину' : `Не вдалося прочитати ${what}`);
      } finally {
        tools();
      }
    }

    dialog.oninput = (e) => {
      if (e.target.id === 's-start') {
        start = parseInt(e.target.value, 10) || 0;
        renumber();
        draw();
        list();
        return;
      }
      const i = e.target.dataset?.i;
      if (i !== undefined) {
        labels[+i] = e.target.value.trim();
        draw();
      }
    };

    dialog.onclick = async (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      const a = b.dataset.s;
      if (a === 'close') finish(null);
      if (a === 'photo') fileInput.click();
      if (a === 'kind') {
        kind = b.dataset.k;
        userKind = true;
        dialog.querySelectorAll('.kinds .kind').forEach((x) => {
          x.classList.toggle('on', x.dataset.k === kind);
          x.setAttribute('aria-pressed', x.dataset.k === kind);
        });
        if (img) { tools(); run(); }
      }
      if (a === 'page') {
        const blob = await getImage(b.dataset.img);
        photo = null;
        if (blob) load(blob);
        else toast('Фото недоступне');
      }
      if (a === 'area') {
        selecting = !selecting;
        b.classList.toggle('on', selecting);
        if (selecting) {
          // Show the whole photo to choose from.
          view = null;
          canvas.width = img.w;
          canvas.height = img.h;
          draw();
          toast('Проведи пальцем навскіс по потрібній області');
        }
        else if (rect) { rect = null; run(); }
      }
      if (a === 'rows' || a === 'columns') { order = a; run(); }
      if (a === 'fewer' || a === 'more') { count = Math.max(3, Math.min(30, count + (a === 'more' ? 3 : -3))); run(); }
      if (a === 'toggle') toggle(+b.dataset.i);
      if (a === 'as-picture') finish({ redirect: 'picture', blob: lastBlob });
      if (a === 'as-legend') finish({ redirect: 'numbers', blob: lastBlob });
      if (a === 'ai') ai(b);
      if (a === 'done') {
        const out = kept().map(({ s, i }) => ({ label: labels[i], hex: hexOf(s) }));
        if (numbered() && out.some((o) => !o.label)) return toast('У кожного кольору має бути номер');
        finish({ items: out, photo, kind });
      }
    };

    fileInput.value = '';
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) { photo = f; load(f); }
    };
    dialog.onclose = () => finish(null);
    dialog.showModal();
    if (opts.initialBlob) { photo = opts.initialBlob; load(opts.initialBlob); }
    else if (initialImageId) getImage(initialImageId).then((b) => b && load(b));
  });
}
