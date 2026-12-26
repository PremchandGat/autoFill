// Image and PDF helpers for uploads: read a portal's size rules, fit an image
// to them, crop, and write PDFs from images. No pdf.js here (see docs.js).

// Size and type rules printed near an upload field, e.g. "JPG, max 100 KB",
// "20-50 KB", "between 10 KB and 1 MB", "200 x 230 px", accept=".pdf".
export function limitsFromField(field) {
  const t = `${field.label || ''} ${field.hint || ''} ${field.placeholder || ''}`.toLowerCase().replace(/kilo\s*bytes?/g, 'kb').replace(/mega\s*bytes?/g, 'mb');
  const kb = (n, u) => Math.round(parseFloat(n) * (u === 'mb' ? 1024 : 1));
  const N = '(\\d+(?:\\.\\d+)?)\\s*(kb|mb)';
  const range = t.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(kb|mb)?\\s*(?:-|–|to|से|and)\\s*${N}`));
  const minM = t.match(new RegExp(`(?:min(?:imum)?|at least|न्यूनतम)\\D{0,12}?${N}`));
  const maxM = t.match(new RegExp(`(?:max(?:imum)?|upto|up to|less than|not more than|below|under|within|<=?|अधिकतम)\\D{0,12}?${N}`))
    || (minM ? t.replace(minM[0], '') : t).match(new RegExp(N));
  const dims = t.match(/(\d{2,4})\s*(?:px)?\s*[x×*]\s*(\d{2,4})(?!\s*(?:cm|mm|\d))/);
  const src = (field.accept || '').toLowerCase() || t; // the accept attribute wins over the words
  const types = [];
  if (/jpe?g|image\/\*/.test(src)) types.push('image/jpeg');
  if (/png|image\/\*/.test(src)) types.push('image/png');
  if (/pdf/.test(src)) types.push('application/pdf');
  return {
    minKB: range ? kb(range[1], range[2] || range[4]) : minM ? kb(minM[1], minM[2]) : 0,
    maxKB: range ? kb(range[3], range[4]) : maxM ? kb(maxM[1], maxM[2]) : 0,
    width: dims ? +dims[1] : 0,
    height: dims ? +dims[2] : 0,
    types, // empty: any type
  };
}

// Short description of the rules, for the panel.
export function describeLimits(l) {
  const kinds = l.types.map((t) => ({ 'image/jpeg': 'JPG', 'image/png': 'PNG', 'application/pdf': 'PDF' }[t]));
  const size = l.minKB && l.maxKB ? `${l.minKB}–${l.maxKB} KB` : l.maxKB ? `≤ ${l.maxKB} KB` : l.minKB ? `≥ ${l.minKB} KB` : '';
  return [kinds.join('/'), size, l.width ? `${l.width}×${l.height} px` : ''].filter(Boolean).join(', ');
}

const draw = (src, w, h, crop) => {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, w, h);
  if (crop) ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
  else ctx.drawImage(src, 0, 0, w, h);
  return c;
};

// Re-encode an image within maxKB (and above minKB). With width and height it
// is cropped to that shape from the middle, then scaled, never stretched.
export async function fitImage(blob, { maxKB = 0, minKB = 0, width = 0, height = 0, type = 'image/jpeg', maxSide = 1200 } = {}) {
  if (!blob.type.startsWith('image/')) return blob;
  const bmp = await createImageBitmap(blob);
  let w = bmp.width, h = bmp.height, crop = null;
  const fixed = !!(width && height);
  if (fixed) {
    const k = Math.min(bmp.width / width, bmp.height / height);
    crop = { w: width * k, h: height * k };
    crop.x = (bmp.width - crop.w) / 2; crop.y = (bmp.height - crop.h) / 2;
    w = width; h = height;
  } else {
    const f = Math.min(1, maxSide / Math.max(w, h));
    w = Math.round(w * f); h = Math.round(h * f);
  }
  let quality = 0.92;
  let out;
  for (let i = 0; i < 16; i++) {
    out = await draw(bmp, w, h, crop).convertToBlob({ type, quality });
    if (!maxKB || out.size <= maxKB * 1024) break;
    if (quality > (fixed ? 0.15 : 0.45) && type === 'image/jpeg') quality -= 0.08;
    else if (!fixed) { w = Math.round(w * 0.85); h = Math.round(h * 0.85); }
    else break; // fixed pixel size and lowest quality: this is as small as it gets
  }
  // too small for a minimum: raise quality, then size
  for (let i = 0; i < 8 && minKB && out.size < minKB * 1024 && type === 'image/jpeg'; i++) {
    if (quality < 1) quality = Math.min(1, quality + 0.08);
    else if (!fixed) { w = Math.round(w * 1.2); h = Math.round(h * 1.2); }
    else break;
    out = await draw(bmp, w, h, crop).convertToBlob({ type, quality });
  }
  return out;
}

// Cut a box out of an image. box: [left, top, right, bottom] as 0-1000 of the
// width and height; pad widens it a little on each side.
export async function cropBitmap(src, box, pad = 0.04) {
  const W = src.width, H = src.height;
  const [l, t, r, b] = box.map((v) => v / 1000);
  const px = (r - l) * pad, py = (b - t) * pad;
  const x = Math.max(0, (l - px) * W), y = Math.max(0, (t - py) * H);
  const w = Math.min(W, (r + px) * W) - x, h = Math.min(H, (b + py) * H) - y;
  return draw(src, Math.round(w), Math.round(h), { x, y, w, h }).convertToBlob({ type: 'image/jpeg', quality: 0.95 });
}

// Minimal PDF writer: one JPEG per page, fitted inside the page with margin m.
// pages: [{ jpeg: Uint8Array, w, h, pw, ph, m }], page size pw x ph in points.
export function jpegsToPdf(pages) {
  const enc = new TextEncoder();
  const chunks = [], offsets = [];
  let len = 0;
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, dict, stream) => {
    offsets[n] = len;
    push(`${n} 0 obj\n${dict}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const pg = 3 + i * 3, m = p.m || 0;
    const s = Math.min((p.pw - 2 * m) / p.w, (p.ph - 2 * m) / p.h);
    const dw = p.w * s, dh = p.h * s;
    const content = enc.encode(`q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${((p.pw - dw) / 2).toFixed(2)} ${((p.ph - dh) / 2).toFixed(2)} cm /Im0 Do Q`);
    obj(pg, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.pw.toFixed(2)} ${p.ph.toFixed(2)}] /Resources << /XObject << /Im0 ${pg + 1} 0 R >> >> /Contents ${pg + 2} 0 R >>`);
    obj(pg + 1, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    obj(pg + 2, `<< /Length ${content.length} >>`, content);
  });
  const size = 3 + pages.length * 3;
  const xref = len;
  push(`xref\n0 ${size}\n0000000000 65535 f \n${offsets.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`);
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

export const A4 = { w: 595.28, h: 841.89 };

// Pictures (ImageBitmaps with page sizes) to one PDF, within maxKB if given:
// lowers JPEG quality first, then resolution. maxSide 1754 px = A4 at 150 dpi.
export async function bitmapsToPdf(srcs, maxKB = 0, maxSide = 1754) {
  let q = 0.82, f = 1, out;
  for (let i = 0; i < 14; i++) {
    const pages = [];
    for (const s of srcs) {
      const k = Math.min(1, maxSide / Math.max(s.bmp.width, s.bmp.height)) * f;
      const w = Math.max(1, Math.round(s.bmp.width * k)), h = Math.max(1, Math.round(s.bmp.height * k));
      const jpeg = new Uint8Array(await (await draw(s.bmp, w, h).convertToBlob({ type: 'image/jpeg', quality: q })).arrayBuffer());
      pages.push({ jpeg, w, h, pw: s.pw, ph: s.ph, m: s.m });
    }
    out = jpegsToPdf(pages);
    if (!maxKB || out.size <= maxKB * 1024) break;
    if (q > 0.42) q -= 0.1; else f *= 0.8;
  }
  return out;
}

export const kbText = (blob) => `${Math.max(1, Math.round(blob.size / 1024))} KB`;
