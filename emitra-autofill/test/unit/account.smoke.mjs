// The panel with an account: sign up, verify, free scans, plan needed, payment,
// sign out. Supabase and Chrome are pretend ones.
import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { fakeSupabase } from './fake-supabase.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// copy the extension and swap docs.js for a stub without pdf.js
const tmp = path.join(os.tmpdir(), 'eaf-account-test');
mkdirSync(tmp, { recursive: true });
cpSync(path.join(root, 'extension'), path.join(tmp, 'extension'), { recursive: true });
writeFileSync(path.join(tmp, 'extension/lib/docs.js'), `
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
export async function renderDocument(c, file, doc){ const p=document.createElement('pre'); p.textContent=await file.text(); c.replaceChildren(p); return ()=>{}; }
`);

// --- the side panel page ---
const panelHtml = readFileSync(path.join(root, 'extension/sidepanel/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const panel = new JSDOM(panelHtml, { url: 'chrome-extension://test/sidepanel/index.html', pretendToBeVisual: true });
const w = panel.window;

const mem = { local: {}, session: {} };
const area = (name) => ({
  get: async (k) => (typeof k === 'string' ? (k in mem[name] ? { [k]: mem[name][k] } : {}) : { ...mem[name] }),
  set: async (o) => { Object.assign(mem[name], structuredClone(o)); },
  remove: async (k) => { delete mem[name][k]; },
});
const opened = [];
const chrome = {
  storage: { local: area('local'), session: { ...area('session'), clear: async () => { mem.session = {}; } } },
  runtime: { getURL: (p) => 'chrome-extension://test/' + p, onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true, result: [] }) },
  tabs: { query: async () => [], create: async (o) => opened.push(o.url), onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
};

// the pretend server
const user = { id: 'u1', email: 'shop@x.in', identities: [{}] };
const srv = { verified: false, session: null, shop: null, meta: null, customers: [], orders: [], members: [], paid: false };
const err = (code, message) => ({ data: null, error: Object.assign(new Error(message || code), { code }) });
const http = (status, body) => ({ data: null, error: { name: 'FunctionsHttpError', message: 'http', context: Response.json(body, { status }) } });
const client = fakeSupabase({
  tables: { emitra_shop_members: srv.members, emitra_customers: srv.customers, emitra_orders: srv.orders, emitra_settings: [{ free_docs: 10 }], emitra_plans: [{ id: 'starter', name: 'Starter', price_inr: 199, credit_inr: 199 }] },
  auth: {
    getSession: async () => ({ data: { session: srv.session } }),
    onAuthStateChange() {},
    signUp: async ({ email, options }) => { srv.meta = options.data; return { data: { user: { ...user, email } }, error: null }; },
    signInWithPassword: async ({ password }) => (password !== 'secret-pass' ? err('invalid_credentials') : !srv.verified ? err('email_not_confirmed') : (srv.session = { user }, { data: {}, error: null })),
    verifyOtp: async ({ token, type }) => (token === '123456' && type === 'signup' ? (srv.verified = true, { data: {}, error: null }) : err('otp_expired')),
    signOut: async () => { srv.session = null; return { error: null }; },
  },
  rpc: async (n) => { assert.equal(n, 'emitra_create_my_shop'); srv.shop = { id: 's1', name: srv.meta.emitra_shop, free_docs_used: 9, balance_inr: 0 }; srv.members.push({ role: 'owner', shops: srv.shop }); return { data: 's1', error: null }; },
  functions: { invoke: async (name, { body }) => {
    if (name === 'emitra-billing' && body.action === 'buy') { srv.orders.push({ id: 'o1', status: 'created' }); return { data: { url: 'https://rzp.io/i/x' }, error: null }; }
    if (name === 'emitra-billing') { if (!srv.paid) return { data: { paid: 0 }, error: null }; srv.shop.balance_inr = 199; srv.orders.length = 0; return { data: { paid: 1 }, error: null }; }
    if (srv.shop.free_docs_used >= 10 && srv.shop.balance_inr <= 0) return http(402, { error: 'Your free documents or balance are used up. Choose a plan to go on.', code: 'pay' });
    srv.shop.free_docs_used++;
    assert.equal(name, 'emitra-ai');
    return { data: { result: { doc_type: 'pan', photo_box: [], signature_box: [], fields: [{ key: 'full_name', value_en: 'Sita Devi', value_hi: 'सीता देवी', guessed: 'none', confidence: 1 }] } }, error: null };
  } },
});
w.supabase = { createClient: () => client };
for (const [k, v] of Object.entries({ window: w, document: w.document, navigator: w.navigator, HTMLElement: w.HTMLElement, Node: w.Node, File: w.File, Blob: w.Blob, DOMParser: w.DOMParser, chrome, confirm: () => true })) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
w.chrome = chrome;

// a customer the first version saved on this PC
await new Promise((ok, no) => {
  const r = indexedDB.open('eaf', 1);
  r.onupgradeneeded = () => { for (const s of ['customers', 'documents']) r.result.createObjectStore(s, { keyPath: 'id' }); r.result.createObjectStore('blobs'); };
  r.onerror = () => no(r.error);
  r.onsuccess = () => {
    const t = r.result.transaction(['customers', 'documents', 'blobs'], 'readwrite');
    t.objectStore('customers').put({ id: 'old-1', profile: { full_name: { en: 'Old Customer' } }, sources: {}, consent_at: '2026-12-01' });
    t.objectStore('documents').put({ id: 'd-1', customer_id: 'old-1', name: 'old.jpg', mime: 'image/jpeg', status: 'done', doc_type: 'pan', text: '', fields: [], created_at: '2026-12-01' });
    t.objectStore('blobs').put('old bytes', 'd-1');
    t.oncomplete = () => { r.result.close(); ok(); };
  };
});

await import(pathToFileURL(path.join(tmp, 'extension/sidepanel/main.js')).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = () => w.document.body.textContent;
const until = async (re) => { for (let i = 0; i < 40 && !re.test(page()); i++) await sleep(50); assert.match(page(), re); };
const button = (text) => Array.from(w.document.querySelectorAll('button')).find((b) => b.textContent.trim().startsWith(text));
const type = (label, value) => { const i = Array.from(w.document.querySelectorAll('.auth label')).find((l) => l.textContent.startsWith(label)).querySelector('input'); i.value = value; i.dispatchEvent(new w.Event('input')); };
const send = () => w.document.querySelector('.auth form').dispatchEvent(new w.Event('submit', { cancelable: true }));
let passed = 0;
const ok = (n) => { passed++; console.log('ok  ', n); };

await until(/Sign in/);
assert.equal(w.document.querySelector('.tabs').hidden, true);
assert.doesNotMatch(page(), /AI provider|Supabase|developers/i);
ok('a new user only sees the sign-in screen');

button('Create account').click();
type('Shop name', 'Sharma e-Mitra'); type('Email', 'shop@x.in'); type('Password', 'secret-pass'); send();
await until(/Verify your email/);
assert.deepEqual(srv.meta, { emitra_shop: 'Sharma e-Mitra' });
send(); // Continue without verifying
await until(/Verify your email first/);
assert.equal(srv.shop, null);
type('Code', '000000'); send();
await until(/code is wrong or too old/);
type('Code', '123456'); send();
await until(/Sharma e-Mitra · 1 free document left/);
assert.equal(w.document.querySelector('.tabs').hidden, false);
ok('sign-up: no way in before the email is verified, then the shop opens with free documents');

assert.match(page(), /1 customer from before you had an account/);
button('Move to my account').click();
await until(/Moved 1 to your account/);
await until(/Old Customer/);
assert.doesNotMatch(page(), /from before you had an account/);
assert.deepEqual([srv.customers[0].full_name_en, client.files.size], ['Old Customer', 1]);
assert.ok(!(await indexedDB.databases()).some((d) => d.name === 'eaf'));
ok('customers saved on this PC by the first version move into the account');

button('New customer').click(); await sleep(100);
w.document.querySelector('.card input[type=checkbox]').click();
const picker = w.document.querySelector('.drop input[type=file]');
const F = (await import('node:buffer')).File;
Object.defineProperty(picker, 'files', { value: [new F(['x'], 'pan.jpg', { type: 'image/jpeg' })], configurable: true });
picker.dispatchEvent(new w.Event('change')); await sleep(100);
button('2. Scan with AI (1 document)').click();
await until(/Choose a plan/);
assert.equal(srv.customers.at(-1).full_name_en, 'Sita Devi');
const picker2 = w.document.querySelector('.drop input[type=file]');
Object.defineProperty(picker2, 'files', { value: [new F(['x'], 'b.jpg', { type: 'image/jpeg' })], configurable: true });
picker2.dispatchEvent(new w.Event('change')); await sleep(150);
button('2. Scan with AI (1 document)').click();
await until(/free documents or balance are used up/);
ok('the last free document is scanned, the next one asks for a plan');

button('See plans').click();
await until(/Starter/);
assert.doesNotMatch(page(), /Where data is kept|AI provider|API key|Supabase|AI reading/i);
const mail = w.document.querySelector('#plan a[href^="mailto:"]');
assert.equal(mail.textContent, 'premchandg278@gmail.com');
assert.match(decodeURIComponent(mail.href), /Shop: Sharma e-Mitra\nAccount email: shop@x\.in/);
button('Pay ₹199').click(); await sleep(150);
assert.deepEqual(opened, ['https://rzp.io/i/x']);
srv.paid = true;
button('I have paid').click();
await until(/₹199.00 left/);
ok('the plan screen shows whom to write to, and paying a plan updates the balance');

button('Sign out').click();
await until(/Forgot password/);
assert.doesNotMatch(page(), /mobile number/i);
assert.doesNotMatch(w.document.getElementById('view').textContent, /Sita/);
type('Email', 'shop@x.in'); type('Password', 'wrong-pass'); send();
await until(/Wrong email or password/);
type('Password', 'secret-pass'); send();
await until(/Sharma e-Mitra · ₹199.00 left/);
ok('sign out, then sign in again with the email');

console.log(`\n${passed} passed`);
process.exit(0);
