// Upload rules parsing and the tiny PDF writer (no browser needed).
import assert from 'node:assert/strict';
import { limitsFromField, describeLimits, jpegsToPdf } from '../../extension/lib/files.js';

let passed = 0;
const ok = (name) => { passed++; console.log('ok  ', name); };
const L = (label, accept = '', hint = '') => limitsFromField({ label, accept, hint });

assert.deepEqual(L('Photo (JPG, max 50 KB)'), { minKB: 0, maxKB: 50, width: 0, height: 0, types: ['image/jpeg'] });
assert.equal(L('Signature', '', 'Size between 10 KB and 1 MB').maxKB, 1024);
assert.equal(L('Signature', '', 'Size between 10 KB and 1 MB').minKB, 10);
assert.equal(L('Photo', '', 'Minimum 10 KB, maximum 40 KB').minKB, 10);
assert.equal(L('Photo', '', 'Minimum 10 KB, maximum 40 KB').maxKB, 40);
assert.equal(L('Photo', '', 'minimum 10 KB').maxKB, 0); // a minimum alone is not a maximum
assert.equal(L('फोटो (अधिकतम 30 KB)').maxKB, 30);
assert.deepEqual(L('Caste certificate', '.pdf', 'Upload JPG or PDF up to 200 KB').types, ['application/pdf']); // accept wins over words
assert.deepEqual(L('Caste certificate', '', 'JPG or PDF, up to 2 MB').types, ['image/jpeg', 'application/pdf']);
assert.equal(L('Photo', '', '3.5 x 4.5 cm').width, 0); // centimetres are not pixels
assert.equal(describeLimits(L('Photo', '', 'JPG, 20-50 KB, 200 x 230 px')), 'JPG, 20–50 KB, 200×230 px');
ok('upload size, type and pixel rules are read from the words near the field');

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const pdf = Buffer.from(await jpegsToPdf([{ jpeg, w: 10, h: 20, pw: 595.28, ph: 841.89, m: 18 }, { jpeg, w: 30, h: 10, pw: 841.89, ph: 595.28 }]).arrayBuffer());
const text = pdf.toString('latin1');
assert.match(text, /^%PDF-1\.4/);
assert.match(text, /\/Count 2/);
const xrefAt = Number(text.match(/startxref\n(\d+)/)[1]);
assert.equal(text.slice(xrefAt, xrefAt + 4), 'xref');
const offsets = text.slice(xrefAt).match(/(\d{10}) 00000 n/g).map((l) => Number(l.slice(0, 10)));
assert.equal(offsets.length, 8);
offsets.forEach((o, i) => assert.equal(text.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`)); // every object where the index says
ok('pictures to PDF: valid page tree and cross-reference table');

console.log(`\n${passed} passed`);
