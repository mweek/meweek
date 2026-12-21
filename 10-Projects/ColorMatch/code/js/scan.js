// Full-screen "scan" flow: open a photo, find colour swatches automatically,
// let the person fix the result, then hand back [{label, hex}] in order.
//   mode 'legend'   → labels are legend numbers (auto-numbered)
//   mode 'swatches' → labels are marker codes (typed by the person)

import { detectSwatches } from './detect.js';
import { whiteBalance } from './paper.js';
import { contrastText } from './color.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const MAX = 720; // analysis size, long side

export function openScan({ dialog, fileInput, mode, pages = [], startNumber = 1, paperHex, getImage, toast, initialImageId }) {
  return new Promise((resolve) => {
    const legend = mode === 'legend';
    let img = null; // { data, w, h }
    let found = [];
    let excluded = new Set();
    let labels = [];
    let order = 'rows';
    let rect = null;
    let selecting = false;
    let start = startNumber;
    let settled = false;
    let photo = null; // a new photo (not one of the book's pages) to keep
    const finish = (v) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      resolve(v);
    };

    dialog.innerHTML = `
      <div class="scan">
        <div class="viewer-bar">
          <button class="icon-btn" data-s="close" aria-label="Закрити">✕</button>
          <strong>${legend ? 'Розпізнати легенду' : 'Скан викрасок'}</strong>
        </div>
        <div class="scan-body">
          <div class="scan-source">
            <p class="muted small">${legend
              ? 'Сфотографуй легенду (кольорові кружечки з номерами) рівно й при денному світлі. Я сам знайду кольори й пронумерую їх.'
              : 'Сфотографуй аркуш із викрасками маркерів на папері книжки. Я знайду кожну викраску — тобі лишиться вписати коди.'}</p>
            ${pages.length ? `<div class="pages small-pages">${pages.map((p, i) => `<button class="thumb" data-s="page" data-img="${esc(p.imageId)}"><img data-img="${esc(p.imageId)}" alt=""><span>${esc(p.title || `Стор. ${i + 1}`)}</span></button>`).join('')}</div>` : ''}
            <button class="btn" data-s="photo">📷 ${pages.length ? 'Інше фото' : 'Обрати фото'}</button>
          </div>
          <div class="scan-work" hidden>
            <div class="scan-tools">
              <button class="btn secondary small" data-s="area">✂ Виділити область</button>
              ${legend ? `<div class="seg-inline" role="group" aria-label="Нумерація">
                <button class="on" data-s="rows">рядками</button><button data-s="columns">стовпцями</button></div>
                <label class="small muted start">з №<input type="number" id="s-start" min="0" value="${start}"></label>` : ''}
            </div>
            <div class="scan-canvas"><canvas id="s-canvas"></canvas></div>
            <p class="small muted" id="s-status"></p>
            <ul class="scan-list" id="s-list"></ul>
          </div>
        </div>
        <div class="scan-foot" hidden>
          <button class="btn block" data-s="done" id="s-done"></button>
        </div>
      </div>`;

    // thumbnails
    dialog.querySelectorAll('img[data-img]').forEach(async (el) => {
      const blob = await getImage(el.dataset.img);
      if (blob) el.src = URL.createObjectURL(blob);
    });

    const canvas = $('#s-canvas', dialog);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let base = null; // ImageBitmap-like source to redraw

    const hexOf = (s) => whiteBalance(s.raw, detection.paper, paperHex);
    let detection = { paper: [255, 255, 255], swatches: [] };

    function run() {
      detection = detectSwatches(img.data, img.w, img.h, { mode, rect, order });
      found = detection.swatches;
      excluded = new Set();
      labels = found.map((_, i) => (legend ? String(start + i) : ''));
      draw();
      list();
    }

    function kept() {
      return found.map((s, i) => ({ s, i })).filter(({ i }) => !excluded.has(i));
    }

    function renumber() {
      if (!legend) return;
      let n = start;
      found.forEach((_, i) => { if (!excluded.has(i)) labels[i] = String(n++); });
    }

    function draw(tempRect) {
      ctx.drawImage(base, 0, 0, img.w, img.h);
      const r = tempRect || rect;
      if (r) {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.rect(0, 0, img.w, img.h);
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill('evenodd');
        ctx.strokeStyle = '#fff';
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 2;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      }
      if (tempRect) return;
      const fs = Math.max(11, Math.round(img.w / 45));
      found.forEach((s, i) => {
        const off = excluded.has(i);
        ctx.lineWidth = Math.max(2, img.w / 300);
        ctx.strokeStyle = off ? 'rgba(120,120,120,0.9)' : '#d6336c';
        ctx.setLineDash(off ? [4, 3] : []);
        ctx.strokeRect(s.x - 2, s.y - 2, s.w + 4, s.h + 4);
        if (off) return;
        const text = labels[i] || (legend ? '?' : String(i + 1));
        ctx.font = `700 ${fs}px system-ui, sans-serif`;
        const tw = ctx.measureText(text).width + 8;
        ctx.fillStyle = '#d6336c';
        ctx.fillRect(s.x - 2, s.y - fs - 6, tw, fs + 4);
        ctx.fillStyle = '#fff';
        ctx.fillText(text, s.x + 2, s.y - 6);
      });
      ctx.setLineDash([]);
    }

    function list() {
      const k = kept();
      $('#s-status', dialog).textContent = found.length
        ? `Знайдено: ${found.length}. Торкнись зайвого на фото, щоб прибрати${legend ? '' : ', і впиши коди маркерів'}.`
        : 'Нічого не знайдено. Спробуй виділити область або зроби фото рівніше й світліше.';
      $('#s-list', dialog).innerHTML = found
        .map((s, i) => {
          const hex = hexOf(s);
          return `<li class="${excluded.has(i) ? 'off' : ''}">
            <span class="num sm" style="background:${hex};color:${contrastText(hex)}">${legend ? esc(labels[i]) : i + 1}</span>
            <input type="text" data-i="${i}" maxlength="${legend ? 12 : 20}" value="${esc(labels[i])}" placeholder="${legend ? '№' : 'код, напр. R14'}" ${legend ? 'inputmode="numeric"' : ''} aria-label="${legend ? 'Номер' : 'Код маркера'}">
            <button class="icon-btn sm" data-s="toggle" data-i="${i}" aria-label="${excluded.has(i) ? 'Повернути' : 'Прибрати'}">${excluded.has(i) ? '↺' : '✕'}</button>
          </li>`;
        })
        .join('');
      const done = $('#s-done', dialog);
      done.textContent = legend ? `Додати номери: ${k.length}` : `Додати маркери: ${k.length}`;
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
        img = { data, w: canvas.width, h: canvas.height };
        rect = null;
        $('.scan-source', dialog).hidden = true;
        $('.scan-work', dialog).hidden = false;
        $('.scan-foot', dialog).hidden = false;
        run();
      } catch {
        toast('Не вдалося відкрити фото');
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
    }

    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * img.w, y: ((e.clientY - r.top) / r.height) * img.h };
    };
    let drag = null;
    canvas.onpointerdown = (e) => {
      if (!img) return;
      if (selecting) {
        drag = pos(e);
        canvas.setPointerCapture(e.pointerId);
      }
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
        $('[data-s="area"]', dialog).classList.remove('on');
        rect = r.w > 12 && r.h > 12 ? r : null;
        run();
        return;
      }
      const hit = found.findIndex((s) => p.x >= s.x - 4 && p.x <= s.x + s.w + 4 && p.y >= s.y - 4 && p.y <= s.y + s.h + 4);
      if (hit >= 0) toggle(hit);
    };

    function toggle(i) {
      if (excluded.has(i)) excluded.delete(i);
      else excluded.add(i);
      renumber();
      draw();
      list();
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
        const badge = e.target.previousElementSibling;
        if (legend && badge) badge.textContent = labels[+i];
      }
    };

    dialog.onclick = async (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      const a = b.dataset.s;
      if (a === 'close') finish(null);
      if (a === 'photo') fileInput.click();
      if (a === 'page') {
        const blob = await getImage(b.dataset.img);
        photo = null;
        if (blob) load(blob);
        else toast('Фото недоступне');
      }
      if (a === 'area') {
        selecting = !selecting;
        b.classList.toggle('on', selecting);
        if (selecting) toast('Проведи пальцем навскіс по області з легендою');
        else if (rect) { rect = null; run(); }
      }
      if (a === 'rows' || a === 'columns') {
        order = a;
        dialog.querySelectorAll('[data-s="rows"],[data-s="columns"]').forEach((x) => x.classList.toggle('on', x === b));
        run();
      }
      if (a === 'toggle') toggle(+b.dataset.i);
      if (a === 'done') {
        const out = kept().map(({ s, i }) => ({ label: labels[i], hex: hexOf(s) }));
        if (legend && out.some((o) => !o.label)) return toast('У кожного кольору має бути номер');
        finish({ items: out, photo });
      }
    };

    fileInput.value = '';
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) { photo = f; load(f); }
    };
    dialog.onclose = () => finish(null);
    dialog.showModal();
    if (initialImageId) getImage(initialImageId).then((b) => b && load(b));
  });
}
