// Aadhaar numbers are stored with the last 4 digits only. Used by the panel and
// by the emitra-ai server function, which gets a copy: `npm run sync` in test/.
const mask = (t) => String(t || '').replace(/(?<!\d)\d{4}([\s-]?)\d{4}\1(\d{4})(?!\d)/g, 'XXXX XXXX $2');
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

// doc: { text, fields: [{ key, value_en, value_hi }], details: [{ section, label, value }] }
export function maskAadhaar(doc) {
  // other 12-digit numbers (ration card, account) stay: only what is an Aadhaar is masked
  const own = list(doc.fields).filter((f) => f.key === 'aadhaar').map((f) => String(f.value_en || f.value_hi).replace(/\D/g, ''));
  const isAadhaar = (d) => /a+dha+r|\buid|आधार/i.test(d.section + ' ' + d.label) || /(?<!\d)\d{4}([\s-])\d{4}\1\d{4}(?!\d)/.test(d.value) || own.includes(String(d.value).replace(/\D/g, ''));
  return {
    ...doc, text: mask(doc.text),
    fields: list(doc.fields).map((f) => (f.key === 'aadhaar' ? { ...f, value_en: mask(f.value_en), value_hi: mask(f.value_hi) } : f)),
    details: list(doc.details).map((d) => (isAadhaar(d) ? { ...d, value: mask(d.value) } : d)),
  };
}
