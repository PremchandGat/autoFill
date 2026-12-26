// Reading and showing customer documents in the side panel:
//  - PDFs are drawn page by page with a selectable text layer (pdf.js), so the
//    operator can select and copy text straight from the document.
//  - Word files are shown as formatted text (mammoth).
//  - Images are shown with zoom/rotate.
//  - Plain text is shown as is.
// Above each one: the details AI read from it, as tags (tags.js).
// Also: photo/signature resizing to a portal's size limit.

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { fitImage, bitmapsToPdf, cropBitmap, A4 } from './files.js';
import { el, docTags } from './tags.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');

// pdf.js 6: the loading task, not the document, is what gets destroyed.
const tasks = new WeakMap();
async function openPdf(file) {
  const task = pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await task.promise;
  tasks.set(pdf, task);
  return pdf;
}
const closePdf = (pdf) => tasks.get(pdf)?.destroy();

export function kindOf(fileOrDoc) {
  const type = (fileOrDoc.type || fileOrDoc.mime || '').toLowerCase();
  const name = (fileOrDoc.name || '').toLowerCase();
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (type.includes('wordprocessingml') || name.endsWith('.docx')) return 'docx';
  if (type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|heic)$/.test(name)) return 'image';
  if (type.startsWith('text/') || name.endsWith('.txt')) return 'text';
  return 'other';
}

export async function fileToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}

// Text that can be read without AI: the PDF text layer, Word text, plain text.
export async function extractText(file) {
  const kind = kindOf(file);
  if (kind === 'text') return file.text();
  if (kind === 'docx') {
    const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return r.value || '';
  }
  if (kind === 'pdf') {
    const pdf = await openPdf(file);
    const out = [];
    for (let p = 1; p <= Math.min(pdf.numPages, 30); p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      let line = '';
      let lastY = null;
      for (const it of tc.items) {
        const y = it.transform ? Math.round(it.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) { out.push(line); line = ''; }
        line += (line && !line.endsWith(' ') ? ' ' : '') + (it.str || '');
        lastY = y;
      }
      if (line) out.push(line);
      out.push('');
    }
    await closePdf(pdf);
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return '';
}

// Scanned PDFs have no text layer: render their first pages to images for AI.
export async function pdfPagesAsImages(file, maxPages = 3, scale = 1.6) {
  const pdf = await openPdf(file);
  const imgs = [];
  for (let p = 1; p <= Math.min(pdf.numPages, maxPages); p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale });
    const canvas = new OffscreenCanvas(vp.width, vp.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    imgs.push(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
  }
  await closePdf(pdf);
  return imgs;
}

function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((n) => {
    for (const a of Array.from(n.attributes)) {
      if (/^on/i.test(a.name) || (a.name === 'href' && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
    }
  });
  return doc.body.firstChild;
}

// Draw a document into `container`. Returns a cleanup function.
export async function renderDocument(container, file, doc, { onCopy } = {}) {
  container.replaceChildren();
  const kind = kindOf(file);
  const urls = [];
  const tags = docTags(doc, onCopy || ((t) => navigator.clipboard.writeText(t)));
  if (tags) container.append(tags);

  if (kind === 'pdf') {
    const pdf = await openPdf(file);
    const width = Math.max(container.clientWidth - 16, 260);
    for (let p = 1; p <= Math.min(pdf.numPages, 20); p++) {
      const page = await pdf.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const vp = page.getViewport({ scale });
      const wrap = el('div', { class: 'pdf-page' });
      wrap.style.width = vp.width + 'px';
      wrap.style.height = vp.height + 'px';
      const canvas = el('canvas');
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = vp.width + 'px';
      canvas.style.height = vp.height + 'px';
      const tl = el('div', { class: 'textLayer' });
      tl.style.setProperty('--scale-factor', String(scale));
      tl.style.setProperty('--total-scale-factor', String(scale));
      wrap.append(canvas, tl);
      container.append(wrap);
      await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;
      const textLayer = new pdfjsLib.TextLayer({ textContentSource: await page.getTextContent(), container: tl, viewport: vp });
      await textLayer.render();
    }
    if (pdf.numPages > 20) container.append(el('p', { class: 'muted' }, `Showing 20 of ${pdf.numPages} pages.`));
    return () => closePdf(pdf);
  }

  if (kind === 'image') {
    const url = URL.createObjectURL(file);
    urls.push(url);
    let zoom = 1;
    let rot = 0;
    const img = el('img', { src: url, class: 'doc-img', alt: doc?.name || 'document' });
    const apply = () => { img.style.transform = `rotate(${rot}deg) scale(${zoom})`; };
    const tools = el('div', { class: 'img-tools' },
      el('button', { onclick: () => { zoom = Math.min(zoom + 0.25, 4); apply(); } }, 'Zoom in'),
      el('button', { onclick: () => { zoom = Math.max(zoom - 0.25, 0.5); apply(); } }, 'Zoom out'),
      el('button', { onclick: () => { rot = (rot + 90) % 360; apply(); } }, 'Rotate'));
    container.append(tools, el('div', { class: 'img-wrap' }, img));
    if (doc?.text) container.append(el('div', { class: 'doc-text', title: 'Text read from this image. Select any part to copy it.' }, el('div', { class: 'muted small' }, 'Text read from this image (select to copy):'), el('pre', {}, doc.text)));
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }

  if (kind === 'docx') {
    const r = await window.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    container.append(el('div', { class: 'docx' }, sanitizeHtml(r.value)));
    return () => {};
  }

  if (kind === 'text') {
    container.append(el('pre', { class: 'doc-text' }, await file.text()));
    return () => {};
  }

  container.append(el('p', { class: 'muted' }, 'This file type can\'t be shown here. PDF, Word (.docx), images and text files can.'));
  return () => {};
}

// ---------- uploads: fit a file to a portal's rules, make and shrink PDFs ----------
export { limitsFromField, fitImage, describeLimits, kbText } from './files.js';

// Pages of a PDF as ImageBitmaps with their page size in points.
async function pdfPageBitmaps(file, maxPages = 30, scale = 2) {
  const pdf = await openPdf(file);
  const out = [];
  try {
    for (let p = 1; p <= Math.min(pdf.numPages, maxPages); p++) {
      const page = await pdf.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(scale, 2400 / Math.max(base.width, base.height)) });
      const canvas = new OffscreenCanvas(vp.width, vp.height);
      await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      out.push({ bmp: await createImageBitmap(canvas), pw: base.width, ph: base.height, m: 0 });
    }
  } finally { await closePdf(pdf); }
  return out;
}

// Images (and pages of PDFs) in this order to one A4 PDF.
export async function filesToPdf(files, maxKB = 0) {
  const srcs = [];
  for (const f of files) {
    if (kindOf(f) === 'pdf') { srcs.push(...await pdfPageBitmaps(f)); continue; }
    const bmp = await createImageBitmap(f);
    const wide = bmp.width > bmp.height;
    srcs.push({ bmp, pw: wide ? A4.h : A4.w, ph: wide ? A4.w : A4.h, m: 18 });
  }
  return bitmapsToPdf(srcs, maxKB);
}

// A smaller copy of a PDF: pages redrawn as pictures (text stays readable, but
// can no longer be selected). Keeps the original if that is already smaller.
export async function compressPdf(file, maxKB = 0) {
  const out = await bitmapsToPdf(await pdfPageBitmaps(file), maxKB);
  return out.size < file.size ? out : file;
}

// The first page of a PDF as a picture.
export async function pdfFirstPage(file) {
  const [p] = await pdfPageBitmaps(file, 1);
  const c = new OffscreenCanvas(p.bmp.width, p.bmp.height);
  c.getContext('2d').drawImage(p.bmp, 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
}

// Turn any document into what an upload field takes (type, size, pixels).
export async function fitFile(file, lim) {
  const ok = (t) => !lim.types.length || lim.types.includes(t);
  const kind = kindOf(file);
  if (kind === 'pdf' && ok('application/pdf')) return lim.maxKB && file.size > lim.maxKB * 1024 ? compressPdf(file, lim.maxKB) : file;
  if (kind === 'image' && !ok('image/jpeg') && !ok('image/png') && ok('application/pdf')) return filesToPdf([file], lim.maxKB);
  const img = kind === 'pdf' ? await pdfFirstPage(file) : file;
  return fitImage(img, { ...lim, type: ok('image/jpeg') ? 'image/jpeg' : 'image/png', maxSide: lim.maxKB ? 1600 : 1200 });
}

// Cut the person's photo or signature out of a document (an image or page 1 of a PDF).
export async function cropToBox(file, box) {
  const src = kindOf(file) === 'pdf' ? (await pdfPageBitmaps(file, 1))[0].bmp : await createImageBitmap(file);
  return cropBitmap(src, box);
}
