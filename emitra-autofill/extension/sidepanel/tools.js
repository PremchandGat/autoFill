// Tools tab (crop, shrink, convert pictures, pictures to one PDF, smaller PDF)
// and the cropper, which the Fill tab uses too.

import { kindOf, fitImage, filesToPdf, compressPdf, pdfFirstPage, kbText } from '../lib/docs.js';

const mk = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'class') n.className = v; else n.setAttribute(k, v);
  }
  n.append(...kids.flat().filter((c) => c != null && c !== false));
  return n;
};

// ---------- cropper ----------
// Opens a dialog: drag a box (or its corners), pick a shape, rotate. Resolves
// to the cropped picture at full resolution, or null when cancelled.
export async function cropImage(file, { aspect = 0 } = {}) {
  let src = await createImageBitmap(file);
  const shapes = [['Free', 0], ['Photo 3.5×4.5', 3.5 / 4.5], ['Signature', 3]];
  if (aspect && !shapes.some(([, a]) => Math.abs(a - aspect) < 0.01)) shapes.unshift(['As the form asks', aspect]);
  let ratio = aspect;
  const canvas = mk('canvas', { class: 'crop-canvas' });
  const ctx = canvas.getContext('2d');
  let s = 1, rect;
  const W = () => src.width, H = () => src.height;

  const fitAspect = (r) => { // keep the centre, change the shape, stay inside
    if (!ratio) return r;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    let w = r.w, h = w / ratio;
    if (h > r.h) { h = r.h; w = h * ratio; }
    w = Math.min(w, W()); h = w / ratio;
    if (h > H()) { h = H(); w = h * ratio; }
    return { x: Math.min(Math.max(0, cx - w / 2), W() - w), y: Math.min(Math.max(0, cy - h / 2), H() - h), w, h };
  };
  const layout = () => {
    s = Math.min((window.innerWidth - 48) / W(), (window.innerHeight - 190) / H());
    canvas.width = Math.round(W() * s); canvas.height = Math.round(H() * s);
    rect = fitAspect({ x: W() * 0.05, y: H() * 0.05, w: W() * 0.9, h: H() * 0.9 });
    paint();
  };
  const paint = () => {
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    const [x, y, w, h] = [rect.x * s, rect.y * s, rect.w * s, rect.h * s];
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.beginPath(); ctx.rect(0, 0, canvas.width, canvas.height); ctx.rect(x, y, w, h); ctx.fill('evenodd');
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = '#fff';
    for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) ctx.fillRect(cx - 6, cy - 6, 12, 12);
  };

  let drag = null;
  const at = (e) => { const b = canvas.getBoundingClientRect(); return { x: Math.min(W(), Math.max(0, (e.clientX - b.left) / s)), y: Math.min(H(), Math.max(0, (e.clientY - b.top) / s)) }; };
  canvas.addEventListener('pointerdown', (e) => {
    const p = at(e), near = 16 / s;
    const corners = [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h]];
    const ci = corners.findIndex(([cx, cy]) => Math.abs(p.x - cx) < near && Math.abs(p.y - cy) < near);
    if (ci >= 0) drag = { anchor: corners[3 - ci] }; // drag a corner: the opposite one stays
    else if (p.x > rect.x && p.x < rect.x + rect.w && p.y > rect.y && p.y < rect.y + rect.h) drag = { move: { dx: p.x - rect.x, dy: p.y - rect.y } };
    else drag = { anchor: [p.x, p.y] }; // draw a new box
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = at(e);
    if (drag.move) {
      rect = { ...rect, x: Math.min(Math.max(0, p.x - drag.move.dx), W() - rect.w), y: Math.min(Math.max(0, p.y - drag.move.dy), H() - rect.h) };
    } else {
      const [ax, ay] = drag.anchor;
      let w = Math.max(8, Math.abs(p.x - ax)), h = Math.max(8, Math.abs(p.y - ay));
      if (ratio) {
        h = w / ratio;
        const room = p.y < ay ? ay : H() - ay;
        if (h > room) { h = room; w = h * ratio; }
      }
      rect = { x: p.x < ax ? ax - w : ax, y: p.y < ay ? ay - h : ay, w, h };
    }
    paint();
  });
  canvas.addEventListener('pointerup', () => { drag = null; });

  const shape = mk('select', { onchange: () => { ratio = +shape.value; rect = fitAspect(rect); paint(); } }, shapes.map(([t, a]) => mk('option', { value: String(a) }, t)));
  shape.value = String(ratio);
  const rotate = () => { // 90° clockwise
    const c = new OffscreenCanvas(H(), W());
    const x = c.getContext('2d');
    x.translate(H(), 0); x.rotate(Math.PI / 2); x.drawImage(src, 0, 0);
    src = c; layout();
  };
  return new Promise((resolve) => {
    const finish = async (ok) => {
      let out = null;
      if (ok) {
        const c = new OffscreenCanvas(Math.round(rect.w), Math.round(rect.h));
        c.getContext('2d').drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
        out = await c.convertToBlob({ type: file.type === 'image/png' ? 'image/png' : 'image/jpeg', quality: 0.95 });
      }
      dlg.close(); dlg.remove(); resolve(out);
    };
    const dlg = mk('dialog', { class: 'cropper' },
      mk('div', { class: 'row' }, mk('strong', { class: 'grow' }, 'Crop'), shape, mk('button', { onclick: rotate }, 'Rotate ↻')),
      mk('div', { class: 'muted small' }, 'Drag the box or its corners, or draw a new box.'),
      canvas,
      mk('div', { class: 'row end' }, mk('button', { onclick: () => finish(false) }, 'Cancel'), mk('button', { class: 'primary', onclick: () => finish(true) }, 'Done')));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    document.body.append(dlg);
    dlg.showModal();
    layout();
  });
}

// ---------- tools tab ----------
const T = { items: [], out: [], maxKB: '', busy: false };
const base = (name) => name.replace(/\.[^.]+$/, '');

// ctx: { h, toast, dropZone, customerName, addToCustomer(blob, name, docType) }
export function renderTools(view, ctx) {
  const root = mk('div');
  view.append(root);
  const redraw = () => root.replaceChildren(toolsCard(ctx, redraw));
  redraw();
}

function toolsCard(ctx, redraw) {
  const add = (files) => {
    for (const file of files) if (['image', 'pdf'].includes(kindOf(file))) T.items.push({ id: Math.random().toString(36).slice(2), file, url: kindOf(file) === 'image' ? URL.createObjectURL(file) : '' });
    redraw();
  };
  const card = mk('div', { class: 'card' }, mk('h3', {}, 'Photo and PDF tools'),
    ctx.dropZone('Drop photos or PDFs here, or ', add));

  let dragFrom = -1;
  T.items.forEach((it, i) => {
    const row = mk('div', { class: 'row tool-item', draggable: 'true', title: 'Drag to change the order',
      ondragstart: () => { dragFrom = i; },
      ondragover: (e) => e.preventDefault(),
      ondrop: (e) => { e.preventDefault(); if (dragFrom < 0 || dragFrom === i) return; const [m] = T.items.splice(dragFrom, 1); T.items.splice(i, 0, m); redraw(); } },
    mk('span', { class: 'grip' }, '⋮⋮'),
    it.url ? mk('img', { class: 'thumb', src: it.url, alt: '' }) : mk('span', { class: 'thumb pdf' }, 'PDF'),
    mk('span', { class: 'grow small' }, it.file.name, mk('div', { class: 'muted small' }, kbText(it.file))),
    it.url ? mk('button', { class: 'small', onclick: async () => {
      const out = await cropImage(it.file);
      if (!out) return;
      it.file = new File([out], it.file.name, { type: out.type });
      URL.revokeObjectURL(it.url); it.url = URL.createObjectURL(it.file);
      redraw();
    } }, 'Crop') : null,
    mk('button', { class: 'small', title: 'Remove', onclick: () => { T.items.splice(i, 1); redraw(); } }, '✕'));
    card.append(row);
  });

  if (T.items.length) {
    const imgs = T.items.filter((it) => it.url).length, pdfs = T.items.length - imgs;
    const max = mk('input', { type: 'number', min: '1', placeholder: 'e.g. 50', value: T.maxKB, style: 'width:90px', oninput: () => { T.maxKB = max.value; } });
    const run = (fn) => async () => {
      if (T.busy) return;
      T.busy = true; redraw();
      try { T.out.unshift(...await fn(Number(T.maxKB) || 0)); } catch (e) { ctx.toast(e.message || String(e), 5000); }
      T.busy = false; redraw();
    };
    const asImage = (type, ext) => run((kb) => Promise.all(T.items.map(async (it) => {
      const img = it.url ? it.file : await pdfFirstPage(it.file);
      const out = await fitImage(img, { maxKB: kb, type, maxSide: kb ? 1600 : 4000 });
      return { blob: out, name: `${base(it.file.name)}.${ext}`, note: kb && out.size > kb * 1024 ? `could not get under ${kb} KB` : !it.url ? 'first page' : '' };
    })));
    card.append(
      T.items.length > 1 ? mk('p', { class: 'muted small' }, 'Drag the rows to set the page order for the PDF.') : null,
      mk('div', { class: 'row', style: 'margin-top:8px' }, mk('label', { class: 'small' }, 'Max size (KB, optional) '), max),
      mk('div', { class: 'row', style: 'margin-top:6px;flex-wrap:wrap' },
        mk('button', { disabled: T.busy, onclick: asImage('image/jpeg', 'jpg') }, 'Save as JPG'),
        mk('button', { disabled: T.busy, onclick: asImage('image/png', 'png') }, 'Save as PNG'),
        mk('button', { class: 'primary', disabled: T.busy, onclick: run(async (kb) => [{ blob: await filesToPdf(T.items.map((it) => it.file), kb), name: `${base(T.items[0].file.name)}${T.items.length > 1 ? '-all' : ''}.pdf` }]) }, T.items.length > 1 ? `Make one PDF (${T.items.length})` : 'Make PDF'),
        pdfs ? mk('button', { disabled: T.busy, onclick: run((kb) => Promise.all(T.items.filter((it) => !it.url).map(async (it) => {
          const out = await compressPdf(it.file, kb);
          return { blob: out, name: `${base(it.file.name)}-small.pdf`, note: out === it.file ? 'already as small as it gets' : kb && out.size > kb * 1024 ? `could not get under ${kb} KB` : '' };
        }))) }, 'Make PDF smaller') : null,
        mk('button', { class: 'small', disabled: T.busy, onclick: () => { T.items.forEach((it) => it.url && URL.revokeObjectURL(it.url)); T.items = []; T.out = []; redraw(); } }, 'Clear')),
      T.busy ? mk('p', { class: 'muted small' }, 'Working…') : null);
  }

  if (T.out.length) {
    card.append(mk('h4', {}, 'Ready'));
    for (const o of T.out) {
      const put = ctx.customerName ? mk('select', { class: 'small', onchange: async () => {
        if (!put.value) return;
        const doc = await ctx.addToCustomer(o.blob, o.name, put.value === 'document' ? '' : put.value);
        if (doc) ctx.toast(`Added to ${ctx.customerName}`);
        put.value = '';
      } }, mk('option', { value: '' }, `Add to ${ctx.customerName}…`), mk('option', { value: 'photo' }, 'as photo'), mk('option', { value: 'signature' }, 'as signature'), mk('option', { value: 'document' }, 'as document')) : null;
      card.append(mk('div', { class: 'row' },
        mk('span', { class: 'grow small' }, o.name, mk('div', { class: 'muted small' }, [kbText(o.blob), o.note].filter(Boolean).join(' · '))),
        put,
        mk('a', { class: 'button small', href: URL.createObjectURL(o.blob), download: o.name }, 'Download')));
    }
  }
  return card;
}
