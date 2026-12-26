// End-to-end smoke test of the side panel in jsdom, in local mode:
// new customer -> add a text document -> read details -> scan the test portal
// -> fill step 1 -> check the portal's fields -> history.
// Chrome APIs are mocked; pdf.js is replaced by a stub (no canvas in jsdom).
import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fakeSupabase } from './fake-supabase.mjs';
import { localExtract, guessDocType } from './extract-local.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

// copy the extension and swap docs.js for a stub without pdf.js
const tmp = path.join(os.tmpdir(), 'eaf-panel-test');
mkdirSync(tmp, { recursive: true });
cpSync(path.join(root, 'extension'), path.join(tmp, 'extension'), { recursive: true });
writeFileSync(path.join(tmp, 'extension/lib/docs.js'), `
import { docTags } from './tags.js';
export function kindOf(f){ const n=(f.name||'').toLowerCase(); const t=(f.type||f.mime||''); if(t.startsWith('image/'))return 'image'; if(n.endsWith('.pdf'))return 'pdf'; if(t.startsWith('text/')||n.endsWith('.txt'))return 'text'; return 'other'; }
export async function extractText(f){ return kindOf(f)==='text' ? f.text() : ''; }
export async function fileToBase64(b){ return Buffer.from(await b.arrayBuffer()).toString('base64'); }
export async function fitImage(b){ return b; }
export async function pdfPagesAsImages(){ return []; }
export function limitsFromField(){ return { maxKB: 0, minKB: 0, width: 0, height: 0, types: ['image/jpeg'] }; }
export function describeLimits(){ return 'JPG'; }
export function kbText(b){ return Math.round(b.size/1024)+' KB'; }
export async function fitFile(b){ return b; }
export async function cropToBox(b){ return b; }
export async function pdfFirstPage(b){ return b; }
export async function filesToPdf(){ return new Blob([]); }
export async function compressPdf(b){ return b; }
export async function renderDocument(c, file, doc, { onCopy }){ const p=document.createElement('pre'); p.textContent=await file.text(); c.replaceChildren(p, docTags(doc, onCopy) || ''); return ()=>{}; }
`);

// --- the portal page with the content script ---
const portal = new JSDOM(readFileSync(path.join(root, 'test/forms/portal-like.html'), 'utf8'), { runScripts: 'dangerously', url: 'https://portal.example.gov.in/Apply/Income.aspx', pretendToBeVisual: true });
portal.window.eval(readFileSync(path.join(root, 'extension/content/content.js'), 'utf8'));

// --- the side panel page ---
const panelHtml = readFileSync(path.join(root, 'extension/sidepanel/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const panel = new JSDOM(panelHtml, { url: 'chrome-extension://test/sidepanel/index.html', pretendToBeVisual: true });
const w = panel.window;

// the pretend server; its AI finds numbers and labelled values in text, and knows the bulk documents by name
const db = { emitra_customers: [], emitra_documents: [], emitra_fill_sessions: [], emitra_settings: [{ free_docs: 10 }], emitra_shop_members: [{ role: 'owner', shops: { id: 's1', name: 'Test shop', balance_inr: 100, free_docs_used: 10 } }] };
let READ = {};
const session = { user: { id: 'u1', email: 'shop@x.in' } };
w.supabase = { createClient: () => fakeSupabase({
  tables: db,
  auth: { getSession: async () => ({ data: { session } }), getUser: async () => ({ data: session }), onAuthStateChange() {} },
  functions: { invoke: async (name, { body }) => {
    assert.equal(name, 'emitra-ai');
    if (body.task === 'match') return { data: { result: { matches: [] } }, error: null };
    if (body.task === 'group') return { data: { result: { people: [{ documents: [0, 1, 4] }, { documents: [2, 3, 4] }] } }, error: null };
    const text = body.parts[0].text;
    return { data: { result: READ[body.name] || { doc_type: guessDocType(text), fields: localExtract(text) } }, error: null };
  } },
}) };

const mem = { local: {}, session: {} };
const area = (name) => ({
  get: async (k) => (typeof k === 'string' ? (k in mem[name] ? { [k]: mem[name][k] } : {}) : { ...mem[name] }),
  set: async (o) => { Object.assign(mem[name], structuredClone(o)); },
  remove: async (k) => { delete mem[name][k]; },
});
const listeners = [];
const chrome = {
  storage: { local: area('local'), session: area('session') },
  runtime: {
    getURL: (p) => 'chrome-extension://test/' + p,
    onMessage: { addListener: (f) => listeners.push(f) },
    sendMessage: async (msg) => {
      const e = portal.window.__eaf;
      switch (msg.type) {
        case 'eaf:scan': return { ok: true, result: [{ frameId: 0, ...e.scan() }] };
        case 'eaf:fill': return { ok: true, result: await e.fill(msg.items, { ...msg.opts, speed: 'instant' }) };
        case 'eaf:undo': return { ok: true, result: await e.undo() };
        case 'eaf:read-result': return { ok: true, result: [e.readResult()] };
        default: return { ok: true, result: null };
      }
    },
  },
  tabs: {
    query: async () => [{ id: 1, url: portal.window.location.href }],
    onActivated: { addListener() {} },
    onUpdated: { addListener() {} },
  },
  permissions: { contains: async () => false, request: async () => false },
  windows: { getCurrent: async () => ({}), create: async () => ({}) },
};
for (const [k, v] of Object.entries({ window: w, document: w.document, navigator: w.navigator, HTMLElement: w.HTMLElement, Node: w.Node, File: w.File, Blob: w.Blob, DOMParser: w.DOMParser, chrome, confirm: () => true })) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}
w.chrome = chrome;
let copied = '';
w.navigator.clipboard = { writeText: async (t) => { copied = t; } };

await import(pathToFileURL(path.join(tmp, 'extension/sidepanel/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => w.document.querySelector(sel);
const byText = (tag, text) => Array.from(w.document.querySelectorAll(tag)).find((n) => n.textContent.trim() === text);
const tab = async (name) => { $(`.tabs button[data-tab="${name}"]`).click(); await sleep(150); };
let passed = 0;
const ok = (name) => { passed++; console.log('ok  ', name); };

await sleep(300);
assert.match($('#customer-bar').textContent, /No customer selected/);
ok('panel starts signed in with no customer');

// new customer
await tab('customer');
byText('button', 'New customer').click();
await sleep(50);
const fields = Array.from(w.document.querySelectorAll('.card .field'));
const inputFor = (label, nth = 0) => fields.filter((f) => f.querySelector('label').textContent.startsWith(label))[nth].querySelector('input,select');
const type = (n, v) => { n.value = v; n.dispatchEvent(new w.Event('input', { bubbles: true })); };
const nameBox = inputFor('Full name');
type(nameBox, 'Ramesh Kumar Sharma');
type(fields.find((f) => f.querySelector('label').textContent.startsWith('Full name (हिंदी)')).querySelector('input'), 'रमेश कुमार शर्मा');
type(inputFor('Date of birth'), '07/03/1988');
await sleep(900);
assert.equal(db.emitra_customers.length, 0); // nothing is kept before the customer agreed
assert.match($('.consent').className, /bad/);
assert.match($('.save-note').textContent, /Not saved yet/);
$('.consent input').click();
await sleep(300);
assert.equal(db.emitra_customers.length, 1);
assert.match($('#customer-bar').textContent, /Ramesh Kumar Sharma/);
assert.equal($('.consent'), null);
const again = (label) => Array.from(w.document.querySelectorAll('.card .field')).find((f) => f.querySelector('label').textContent.startsWith(label)).querySelector('input,select');
type(again('Gender'), 'Male');
const mobile = again('Mobile');
type(mobile, '98290');
type(mobile, '9829012345');
await sleep(1000);
assert.equal(mobile.isConnected, true); // saving does not redraw the box being typed in
assert.match($('.save-note').textContent, /All changes saved/);
assert.deepEqual([db.emitra_customers.length, db.emitra_customers[0].mobile, db.emitra_customers[0].profile.gender], [1, '9829012345', 'Male']);
assert.equal(byText('button', 'Save'), undefined);
ok('details save by themselves once the customer agreed, nothing before that');

// add a text document on the Customer screen and read it with the offline rules
const startsWith = (tag, text) => Array.from(w.document.querySelectorAll(tag)).find((n) => n.textContent.trim().startsWith(text));
w.document.querySelector('textarea').value = "Father's Name: Suresh Chand Sharma\nAadhaar No. 2345 6789 0123 (UIDAI)\nJan Aadhaar No: 1234567890\nPIN Code 303702\nDistrict: Jaipur";
byText('button', 'Add text').click();
await sleep(400);
startsWith('button', '2. Scan with AI (1 document)').click();
await sleep(800);
assert.match(w.document.body.textContent, /Added \d+ details from 1 document/);
const { eafLastCustomer } = mem.session;
assert.ok(eafLastCustomer);
ok('text document read and details added to the profile by themselves');

// a second document with a different PIN is listed, not written over the first
w.document.querySelector('textarea').value = 'PIN Code 302001';
byText('button', 'Add text').click();
await sleep(400);
startsWith('button', '2. Scan with AI (1 document)').click();
await sleep(800);
assert.match(w.document.body.textContent, /Documents disagree on these[\s\S]*kept "303702"/);
ok('a differing detail from a later document is listed, the first value kept');

// fill the portal's step 1
await tab('fill');
await sleep(900);
const rows = Array.from(w.document.querySelectorAll('table.fill tr')).slice(1);
assert.ok(rows.length >= 9, 'rows: ' + rows.length);
byText('button', 'Fill ticked fields').click();
await sleep(800);
const pq = (n) => portal.window.document.querySelector(`[name="${n}"]`).value;
assert.equal(pq('ctl00$MainContent$txtApplicantNameEn'), 'Ramesh Kumar Sharma');
assert.equal(pq('ctl00$MainContent$txtApplicantNameHi'), 'रमेश कुमार शर्मा');
assert.equal(pq('ctl00$MainContent$txtFatherName'), 'Suresh Chand Sharma');
assert.equal(pq('ctl00$MainContent$txtDOB'), '07/03/1988');
assert.equal(pq('ctl00$MainContent$txtJanAadhaar'), '1234567890');
assert.equal(pq('ctl00$MainContent$txtAadhaar'), '234567890123');
assert.equal(portal.window.document.getElementById('gM').checked, true);
ok('step 1 of the portal filled from the panel, including the Aadhaar kept for this session');

// the full Aadhaar was not sent to be stored
const saved = db.emitra_customers.find((c) => c.id === eafLastCustomer);
assert.equal(saved.profile.aadhaar, '');
assert.equal(saved.aadhaar_last4, '0123');
assert.ok(db.emitra_documents.length);
assert.doesNotMatch(JSON.stringify(db.emitra_documents), /2345[\s-]?6789[\s-]?0123/);
assert.match(JSON.stringify(db.emitra_documents), /XXXX XXXX 0123/);
ok('stored profile and document details keep only the last 4 Aadhaar digits');

// everything else on a document: tags to copy or drag; scanning again keeps them up to date
const markDoc = db.emitra_documents.at(-1);
READ = { [markDoc.file_name]: { doc_type: 'marksheet_10', fields: [{ key: 'father_name', value_en: 'Suresh Chand Sharma', value_hi: 'सुरेश चंद शर्मा', guessed: 'none', confidence: 1 }], details: [
  { section: 'Hindi', label: 'Marks obtained', value: '78' }, { section: '', label: 'Ration card no.', value: '200001234567' }, { section: '', label: 'Aadhaar no.', value: '234567890123' }] } };
await tab('customer');
Array.from(w.document.querySelectorAll('.card .row')).find((r) => r.textContent.includes(markDoc.file_name) && r.querySelector('button[title^="Read this"]')).querySelector('button[title^="Read this"]').click();
await sleep(800);
assert.deepEqual(db.emitra_documents.find((d) => d.id === markDoc.id).meta.details.map((d) => d.value), ['78', '200001234567', 'XXXX XXXX 0123']); // only the Aadhaar is masked
Array.from(w.document.querySelectorAll('.card .row')).filter((r) => r.textContent.includes(markDoc.file_name)).at(-1).querySelector('button').click();
await sleep(400);
const tags = Array.from(w.document.querySelectorAll('.tags .chip'));
assert.ok(tags.some((c) => c.textContent === 'Marks obtained 78'), 'tags: ' + tags.map((c) => c.textContent));
assert.ok(tags.some((c) => /सुरेश/.test(c.textContent))); // both scripts
const hit = tags.find((c) => c.textContent === 'Marks obtained 78');
hit.click();
await sleep(20);
assert.equal(copied, '78');
const dragged = {};
const ds = new w.Event('dragstart'); ds.dataTransfer = { setData: (k, v) => { dragged[k] = v; } };
hit.dispatchEvent(ds);
assert.deepEqual(dragged, { 'text/plain': '78', 'text/x-emitra-tag': '{"value":"78","alts":[]}' });
READ = {};
const step1 = portal.window.document.body.innerHTML;
portal.window.document.body.innerHTML = '<h3>Class 10</h3><table><tr><th>Subject</th><th>Marks Obtained</th></tr><tr><td>Hindi</td><td><input name=hin></td></tr><tr><td>English</td><td><input name=eng></td></tr></table>';
await tab('customer'); await tab('fill');
await sleep(900);
const hin = Array.from(w.document.querySelectorAll('table.fill tr')).find((r) => /Hindi – Marks Obtained/.test(r.textContent));
assert.equal(hin.querySelector('input.val').value, '78');
assert.match(hin.querySelector('select.key').selectedOptions[0].textContent, /Hindi · Marks obtained/);
const eng = Array.from(w.document.querySelectorAll('table.fill tr')).find((r) => /English – Marks Obtained/.test(r.textContent)).querySelector('select.key');
eng.dispatchEvent(new w.Event('focus'));
assert.equal(eng.querySelectorAll('optgroup option').length, 3); // any detail can be picked by hand
byText('button', 'Fill ticked fields').click();
await sleep(600);
assert.deepEqual(['hin', 'eng'].map((n) => portal.window.document.querySelector(`[name=${n}]`).value), ['78', '']);
portal.window.document.body.innerHTML = step1;
ok('marks go from the marksheet into the subject grid of the page');
ok('every other detail on a document shows as a tag: click copies it, dragging carries it; Aadhaar masked when stored');

// history
await tab('history');
await sleep(300);
assert.match(w.document.body.textContent, /Ramesh Kumar Sharma/);
ok('fill recorded in history');

// bulk: drop documents of two people, AI (stubbed) reads and groups them
const F = (await import('node:buffer')).File;
const f = (key, value_en, value_hi, guessed = 'none', confidence = 0.95) => ({ key, value_en, value_hi, guessed, confidence });
READ = {
  'sita_aadhaar.jpg': { doc_type: 'aadhaar', fields: [f('full_name', 'Sita Devi', 'सीता देवी'), f('dob', '02/02/1990', ''), f('aadhaar', 'XXXX XXXX 4321', '')] },
  'sita_pan.jpg': { doc_type: 'pan', fields: [f('full_name', 'SITA DEVI', 'सीता देवि', 'hi'), f('pan', 'ABCDE1234F', '')] },
  'mohan_voter.jpg': { doc_type: 'voter_id', fields: [f('full_name', 'Mohanlal', 'मोहनलाल', 'en')] },
  'mohan_marks.jpg': { doc_type: 'marksheet_10', fields: [f('full_name', 'Mohan Lal', 'मोहन लाल', 'hi'), f('father_name', 'Ram Lal', 'राम लाल', 'hi')] },
  'family_jan.jpg': { doc_type: 'jan_aadhaar', fields: [f('full_name', 'Mohan Lal', 'मोहन लाल'), f('jan_aadhaar', '1111222233', ''), f('village_city', 'Chomu', 'चौमूं')] },
};
const names = Object.keys(READ);
await tab('customer');
byText('button', 'Add many customers').click();
await sleep(100);
const picker = w.document.querySelector('.drop input[type=file]');
Object.defineProperty(picker, 'files', { value: names.map((n) => new F(['x'], n, { type: 'image/jpeg' })), configurable: true });
picker.dispatchEvent(new w.Event('change'));
await sleep(100);
startsWith('button', 'Read all and make profiles (5 documents)').click();
await sleep(50);
assert.match($('.consent').className, /bad/); // red beside the button, nothing sent
assert.equal(w.document.activeElement, $('.consent input'));
$('.consent input').click();
assert.doesNotMatch($('.consent').className, /bad/);
startsWith('button', 'Read all and make profiles (5 documents)').click();
for (let i = 0; i < 50 && !/Found 2 customers/.test(w.document.body.textContent); i++) await sleep(100);
assert.match(w.document.body.textContent, /Found 2 customers/);
startsWith('button', 'Save 2 customers').click();
for (let i = 0; i < 50 && !/Saved 2 customers/.test(w.document.body.textContent); i++) await sleep(100);
assert.match(w.document.body.textContent, /Saved 2 customers/);
const all = db.emitra_customers;
const sita = all.find((c) => c.full_name_en === 'Sita Devi');
const mohan = all.find((c) => c.full_name_en === 'Mohan Lal');
assert.ok(sita && mohan, 'customers: ' + all.map((c) => c.full_name_en));
assert.equal(sita.profile.full_name.hi, 'सीता देवी'); // printed Hindi kept over the PAN's AI spelling
assert.equal(sita.profile.pan, 'ABCDE1234F');
assert.equal(sita.profile.jan_aadhaar, '1111222233'); // family document: family details only
assert.equal(sita.profile.village_city.en, 'Chomu');
assert.equal(mohan.profile.full_name.hi, 'मोहनलाल'); // printed on the voter ID
assert.equal(mohan.sources.full_name.guess, ''); // the AI-spelled English was replaced by the printed one
assert.equal(mohan.sources.father_name.guess, 'hi');
assert.equal(mohan.profile.jan_aadhaar, '1111222233');
ok('bulk: 5 documents of 2 people become 2 customers; printed spellings win over AI ones');

startsWith('.list-item', 'Mohan Lal').click();
await sleep(300);
assert.equal(w.document.querySelector('#customer-bar select').selectedOptions[0].textContent.split(' · ')[0], 'Mohan Lal');
ok('a customer made in bulk is picked for filling from the top bar');

console.log(`\n${passed} passed`);
process.exit(0);
