// AI calls. Everything goes through the emitra-ai server function: it holds the
// AI key and model (set in the super admin portal), counts the free scans and
// charges the balance.

import { extractText, kindOf, fileToBase64, fitImage, pdfPagesAsImages, compressPdf } from './docs.js';
import { KEYS, DOC_TYPES } from './profile-keys.js';
import { SCHEMA } from './prompts.js';

const LABEL = Object.fromEntries(KEYS.map((k) => [k.key, k.label]));

// Call a server function. Errors carry .code: 'pay' (a plan is needed), 'verify', 'slow'.
export async function invoke(client, name, body) {
  const { data, error } = await client.functions.invoke(name, { body });
  if (!error) return data;
  let j = {};
  try { j = await error.context.json(); } catch (_) {}
  const missing = !j.code && (error.name === 'FunctionsFetchError' || error.context?.status === 404);
  throw Object.assign(new Error(missing ? 'Could not reach the e-Mitra server. Check the internet connection and try again.' : j.error || error.message), { code: j.code });
}

const MAX_PDF = 5 * 1024 * 1024; // bigger scans are shrunk before sending

// The document as parts the server passes on to the AI.
async function toParts(file, text, { pdf = true } = {}) {
  const kind = kindOf(file);
  const asText = (t) => [{ kind: 'text', text: `Document "${file.name}" (text extracted from the file):\n\n${t}` }];
  if (kind === 'pdf') {
    if (pdf) return [{ kind: 'pdf', mime: 'application/pdf', b64: await fileToBase64(file.size > MAX_PDF ? await compressPdf(file, MAX_PDF / 1024) : file) }];
    if (text.trim().length > 200) return asText(text); // PDF with a text layer
    const pages = await pdfPagesAsImages(file, 3); // scanned PDF
    return Promise.all(pages.map(async (b) => ({ kind: 'image', mime: b.type, b64: await fileToBase64(b) })));
  }
  if (kind === 'image') {
    const img = await fitImage(file, { maxKB: 3500 }); // JPEG under every provider's image limit
    return [{ kind: 'image', mime: img.type, b64: await fileToBase64(img) }];
  }
  if (text) return asText(text.slice(0, 60000));
  throw new Error('This file type can\'t be read. Use PDF, JPG, PNG, WEBP or Word.');
}

// Keep only known types and keys; not every provider enforces the schema.
const KNOWN_KEYS = new Set(SCHEMA.properties.fields.items.properties.key.enum);
export function clean(out) {
  const str = (v) => (v == null ? '' : String(v).trim());
  const box = (b) => (Array.isArray(b) && b.length === 4 && b.every((v) => Number.isFinite(+v) && +v >= 0 && +v <= 1000) && b[2] - b[0] > 15 && b[3] - b[1] > 15 ? b.map(Number) : null);
  return {
    doc_type: DOC_TYPES.some((d) => d.id === out?.doc_type) ? out.doc_type : 'other',
    boxes: { photo: box(out?.photo_box), signature: box(out?.signature_box) },
    fields: (Array.isArray(out?.fields) ? out.fields : [])
      .filter((f) => f && KNOWN_KEYS.has(f.key))
      .map((f) => ({
        key: f.key, value_en: str(f.value_en), value_hi: str(f.value_hi),
        guessed: ['en', 'hi'].includes(f.guessed) ? f.guessed : '',
        confidence: Math.min(1, Math.max(0, Number(f.confidence ?? 1) || 0)),
      }))
      .filter((f) => f.value_en || f.value_hi),
    details: (Array.isArray(out?.details) ? out.details : [])
      .map((d) => ({ section: str(d?.section).slice(0, 120), label: str(d?.label).slice(0, 120), value: str(d?.value).slice(0, 1000) }))
      .filter((d) => d.label && d.value).slice(0, 500),
  };
}

const call = (store, task, input) => invoke(store.client, 'emitra-ai', { task, ...input });
const ask = async (store, task, input) => (await call(store, task, input)).result;
const fingerprint = async (file) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');

let pdf = true; // off once the server says the AI in use can't take PDFs
async function readWithAI(store, file, text, again) {
  const file_hash = await fingerprint(file); // the server gives its saved answer for a file it has read, free, unless again
  const send = async () => {
    const parts = await toParts(file, text, { pdf });
    return { parts, out: await call(store, 'read', { name: file.name, parts, file_hash, again }) };
  };
  const { parts, out } = await send().catch((e) => { if (e.code !== 'nopdf') throw e; pdf = false; return send(); });
  const r = { ...clean(out.result), answer_id: out.answer_id || '', saved: !!out.saved };
  // boxes only mean something if the AI saw one picture (or a whole PDF: page 1)
  if (parts.filter((p) => p.kind !== 'text').length !== 1) r.boxes = { photo: null, signature: null };
  return r;
}

// ---------- bulk: whose document is whose ----------
// docs: [{ name, doc_type, fields }] in drop order. Returns lists of indexes,
// one per person; each index is in at least one list.
export async function groupDocuments(store, docs) {
  const r = await ask(store, 'group', { docs });
  const groups = (Array.isArray(r.people) ? r.people : [])
    .map((p) => [...new Set((p.documents || []).map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < docs.length))])
    .filter((g) => g.length);
  const seen = new Set(groups.flat());
  docs.forEach((_, i) => { if (!seen.has(i)) groups.push([i]); });
  return groups;
}

// Read a document: its type, its own text (for copy and paste), the customer
// details for the profile (fields) and everything else on it (details).
export async function readDocument(store, file, { again = false } = {}) {
  let text = '';
  try { text = await extractText(file); } catch (_) { text = ''; }
  const r = await readWithAI(store, file, text, again);
  return { doc_type: r.doc_type, text, fields: r.fields.map((f) => ({ ...f, label: LABEL[f.key] })), details: r.details, boxes: r.boxes, answer_id: r.answer_id, saved: r.saved };
}

// Ask AI which profile key, or which detail of a document (details: [{ id, doc,
// section, label }]), each unmatched field wants. Only labels, names and
// options are sent, never a customer's values.
export async function matchUnknownFields(store, fields, details = []) {
  if (!fields.length) return [];
  const list = fields.map((f) => ({ fid: f.fid, label: f.label, name: f.name, type: f.type, placeholder: f.placeholder, section: f.section, options: (f.options || []).slice(0, 15).map((o) => o.text) }));
  const r = await ask(store, 'match', { fields: list, details });
  return (Array.isArray(r.matches) ? r.matches : []).filter((m) => m && (LABEL[m.key] || details.some((d) => d.id === m.key)));
}
