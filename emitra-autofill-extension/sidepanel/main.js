// Side panel app: customer, documents, fill (with the documents beside the
// form), history and settings. Plain DOM, no framework, no build step.

import { getConfig, setConfig } from '../lib/config.js';
import { getStore } from '../lib/store.js';
import { KEYS, KEY_MAP, GROUPS, DOC_TYPES } from '../lib/profile-keys.js';
import { matchField, valueFor, learn } from '../lib/matcher.js';
import { matchDetails, detailKey, detailValue, findDetail, isDetailKey, typeOf } from '../lib/details.js';
import { renderDocument, kindOf, fileToBase64, limitsFromField, describeLimits, kbText, fitFile, cropToBox, pdfFirstPage } from '../lib/docs.js';
import { cropImage, renderTools } from './tools.js';
import { renderAuth, planCard, accountLine } from './account.js';
import { readDocument, matchUnknownFields, groupDocuments } from '../lib/ai.js';
import { oldCustomerCount, moveOldCustomers, deleteOldCustomers } from '../lib/old-local.js';

// ---------- tiny DOM helper ----------
function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'value') n.value = v;
    else if (k === 'checked') n.checked = !!v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
const $view = document.getElementById('view');
function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, ms);
}
const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const DOC_LABEL = Object.fromEntries(DOC_TYPES.map((d) => [d.id, d.label]));

// ---------- state ----------
const S = {
  cfg: null, store: null, session: null,
  tab: 'fill',
  customer: null, docs: [], files: new Map(), // doc id -> File
  scans: [], rows: [], templates: new Map(), tabId: null, historyRow: null, lastScanAt: 0,
  viewerDocId: null, viewerCleanup: null,
  pending: [], conflicts: [], scanNote: '', scanning: false, consent: false, consentBad: false, progress: new Map(), // Customer screen
  visit: 0, saveNote: null, savedName: '', // visit: goes up when another customer is opened
  oldCustomers: 0, // saved on this PC by the first version, not yet in the account
  needPlan: false, // the last scan stopped because the free documents or balance ran out
  bulk: null, // "Add many customers" screen
  asked: new Set(), // forms whose unmatched fields AI was already asked about
};

async function boot() {
  S.cfg = await getConfig();
  S.store = getStore();
  try { S.session = await S.store.session(); } catch (e) { S.session = null; toast(e.message, 6000); }
  S.oldCustomers = await oldCustomerCount().catch(() => 0);
  if (S.session) { S.store.runRetention().catch(() => {}); catchUpPayments(); }
  S.store.client.auth.onAuthStateChange((event) => { // signed out elsewhere, or the session ran out
    if (event === 'SIGNED_OUT' && S.session) { S.session = null; S.customer = null; S.docs = []; renderHeader(); render(); }
  });
  const { eafLastCustomer } = await chrome.storage.session.get('eafLastCustomer');
  if (eafLastCustomer && S.session) {
    try { await selectCustomer(eafLastCustomer, false); } catch (_) {}
  }
  renderHeader();
  renderCustomerBar();
  switchTab(S.customer ? 'fill' : 'customer');
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'eaf:dropped') toast(msg.note, 4000);
    if (msg.type === 'eaf:tab-fields-changed' && S.tab === 'fill' && S.cfg.autoScan && msg.tabId === S.tabId) scheduleScan();
  });
  chrome.tabs.onActivated.addListener(() => { if (S.tab === 'fill') scheduleScan(0); });
  chrome.tabs.onUpdated.addListener((id, info) => { if (id === S.tabId && info.status === 'complete' && S.tab === 'fill') scheduleScan(); });
}

function renderHeader() {
  const who = document.getElementById('who');
  who.replaceChildren(...(!S.session ? [] : [S.session.shop.name + ' · ', h('button', { class: 'link', title: 'Plan and balance', onclick: () => switchTab('settings') }, accountLine(S.session.shop))]));
  const out = !S.session;
  document.querySelector('.tabs').hidden = out;
  document.getElementById('customer-bar').hidden = out;
}

// After scans and payments: the balance and free documents as the server has them.
async function refreshAccount() {
  if (!S.session) return;
  try { S.session.shop = await S.store.account(); } catch (e) { console.warn(e); }
  if (S.session.shop.balance > 0 || S.session.shop.freeLeft) S.needPlan = false;
  renderHeader();
}
// A plan paid just before the panel was closed.
async function catchUpPayments() {
  try { if (await S.store.hasOpenOrder() && (await S.store.checkPayments()).paid) { await refreshAccount(); toast('Payment received. Your balance is updated.', 5000); render(); } } catch (e) { console.warn(e); }
}
const planNotice = () => (S.needPlan ? h('div', { class: 'notice' }, 'Your free documents or balance are used up. ', h('button', { class: 'primary', onclick: () => switchTab('settings') }, 'See plans')) : null);

async function signedIn() {
  S.store = getStore();
  S.session = await S.store.session();
  S.customer = null; S.docs = []; S.templates.clear();
  S.store.runRetention().catch(() => {});
  catchUpPayments();
  renderHeader(); renderCustomerBar(); switchTab('customer'); toast('Signed in');
}
async function signOut() {
  await finishSaving();
  S.visit++;
  await S.store.client.auth.signOut();
  await chrome.storage.session.clear(); // full Aadhaar numbers kept for this session
  Object.assign(S, { session: null, customer: null, docs: [], pending: [], conflicts: [], scanNote: '', bulk: null, needPlan: false, rows: [] });
  S.files.clear(); S.templates.clear(); S.asked.clear();
  S.store = getStore();
  renderHeader(); render();
}

function renderCustomerBar() {
  const bar = document.getElementById('customer-bar');
  const c = S.customer;
  // quick switch between saved customers, e.g. ones just made with "Add many customers"
  const pick = h('select', { class: 'grow', title: 'Switch customer', onchange: () => { if (pick.value) selectCustomer(pick.value); } },
    h('option', { value: '' }, c ? nameOf(c) || 'Unnamed customer' : 'No customer selected.'));
  S.store.listCustomers('').then((all) => {
    if (!all.length) return;
    pick.append(...all.slice(0, 200).map((x) => h('option', { value: x.id }, [x.full_name_en || x.full_name_hi || 'Unnamed', x.mobile, x.aadhaar_last4 && '••••' + x.aadhaar_last4].filter(Boolean).join(' · '))));
    if (c?.id) { pick.value = c.id; pick.options[0].remove(); }
  }).catch(() => {});
  bar.replaceChildren(h('div', { class: 'row' }, pick,
    c ? h('span', { class: 'muted small' }, `${S.docs.length} document${S.docs.length === 1 ? '' : 's'}`) : null,
    h('button', { class: c ? 'small' : 'primary', onclick: () => { S.bulk = null; switchTab('customer'); } }, c ? 'Customer' : 'Choose customer')));
}

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
function switchTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  render();
  if (tab === 'fill') scheduleScan(0);
}

function render() {
  if (S.viewerCleanup) { try { S.viewerCleanup(); } catch (_) {} S.viewerCleanup = null; }
  const views = { fill: renderFill, customer: renderCustomer, history: renderHistory, settings: renderSettings,
    tools: () => renderTools($view, { h, toast, dropZone, customerName: S.customer?.id ? nameOf(S.customer) || 'this customer' : '', addToCustomer }) };
  $view.replaceChildren();
  if (!S.session) {
    renderAuth($view, { h, client: S.store.client, signedIn });
    return;
  }
  Promise.resolve(views[S.tab]()).catch((e) => $view.append(h('div', { class: 'notice bad' }, String(e.message || e))));
}

// ---------- customer: upload documents, scan with AI, check the details ----------
const nameOf = (c) => c?.profile?.full_name?.en || c?.profile?.full_name?.hi || '';
const textOf = (v) => (typeof v === 'object' ? v?.en || v?.hi : v) || '';
const norm = (s) => String(s || '').toLowerCase().replace(/[\s.,\-/]/g, '');

async function selectCustomer(id, rerender = true) {
  await finishSaving();
  S.visit++; S.saveNote = null;
  S.customer = await S.store.getCustomer(id);
  S.docs = await S.store.listDocuments(id);
  S.files.clear();
  S.pending = []; S.conflicts = []; S.scanNote = '';
  S.historyRow = null;
  S.viewerDocId = S.docs[0]?.id || null;
  await chrome.storage.session.set({ eafLastCustomer: id });
  if (S.scans.length) await buildRows();
  renderCustomerBar();
  if (rerender) render();
}

async function startNewCustomer() {
  await finishSaving();
  S.visit++; S.saveNote = null;
  S.customer = { id: null, profile: {}, sources: {}, consent_at: null };
  S.docs = []; S.pending = []; S.conflicts = []; S.scanNote = ''; S.consent = false; S.consentBad = false;
  renderCustomerBar();
  render();
}

async function renderCustomer() {
  const list = h('div');
  const search = h('input', { type: 'text', placeholder: 'Find customer: name, mobile, last 4 of Aadhaar', oninput: () => load(search.value) });
  async function load(q) {
    if (S.customer && !q) { list.replaceChildren(); return; }
    const items = await S.store.listCustomers(q);
    list.replaceChildren(...(items.length ? items.map((c) => h('div', { class: 'list-item', onclick: () => selectCustomer(c.id) },
      h('div', { class: 'grow' }, h('div', {}, c.full_name_en || c.profile?.full_name?.en || c.full_name_hi || 'Unnamed'),
        h('div', { class: 'muted small' }, [c.mobile, c.aadhaar_last4 ? 'Aadhaar ••••' + c.aadhaar_last4 : '', c.profile?.village_city?.en].filter(Boolean).join(' · '))),
      S.customer?.id === c.id ? h('span', { class: 'badge ok' }, 'Selected') : null))
      : [h('p', { class: 'muted' }, q ? 'No customer matches.' : 'No customers yet. Press New customer.')]));
  }
  if (S.bulk) { $view.append(bulkView()); return; }
  $view.append(h('section', {}, h('div', { class: 'row' }, search,
    h('button', { class: S.customer ? '' : 'primary', onclick: startNewCustomer }, 'New customer'),
    h('button', { title: 'Drop the documents of many customers at once; AI makes one profile per person', onclick: () => { S.bulk = { items: [], groups: null, saved: null, note: '', consent: false }; render(); } }, 'Add many customers')), list));
  if (S.oldCustomers) $view.append(oldCustomersCard());
  await load('');
  if (S.customer) $view.append(customerCard(), detailsEditor());
}

// Customers from the version that kept everything on this PC: move them once.
function oldCustomersCard() {
  const n = `${S.oldCustomers} customer${S.oldCustomers === 1 ? '' : 's'}`;
  const run = (busy, fn) => async (e) => {
    const row = e.target.parentNode;
    row.replaceChildren(busy);
    try { toast(await fn(), 5000); } catch (err) { toast(err.message, 6000); }
    S.oldCustomers = await oldCustomerCount().catch(() => 0);
    renderCustomerBar(); render();
  };
  return h('div', { class: 'notice' }, `${n} from before you had an account are still only on this PC.`,
    h('div', { class: 'row end' },
      h('button', { class: 'small', onclick: (e) => { if (confirm(`Delete ${n} and their documents from this PC? They are not in your account.`)) run('Deleting…', async () => { await deleteOldCustomers(); return 'Deleted from this PC'; })(e); } }, 'Delete them'),
      h('button', { class: 'primary', onclick: run('Moving… keep this panel open.', async () => `Moved ${await moveOldCustomers(S.store, S.cfg)} to your account`) }, 'Move to my account')));
}

function customerCard() {
  const c = S.customer;
  const card = h('div', { class: 'card' }, h('h3', {}, c.id ? nameOf(c) || 'Customer' : 'New customer'));
  const drop = dropZone('1. Drop Aadhaar, Jan Aadhaar, marksheets, photos or PDFs here, or ', addFiles);
  const pasted = h('textarea', { placeholder: 'WhatsApp message, address, details…' });
  card.append(drop, h('details', { class: 'small' }, h('summary', { class: 'muted' }, 'Or paste text the customer sent'), pasted,
    h('div', { class: 'row end' }, h('button', { onclick: () => {
      if (pasted.value.trim()) addFiles([new File([pasted.value], `Pasted text ${new Date().toLocaleTimeString('en-IN')}.txt`, { type: 'text/plain' })]);
    } }, 'Add text'))));

  if (S.scanning) {
    card.append(h('div', { class: 'scan-all' }, h('div', { class: 'small', 'data-prog-label': 'all' }, progressLabel('all')), progressBar('all', true)));
  }
  for (const doc of S.docs) {
    const badge = { processing: h('span', { class: 'badge warn' }, 'Reading…'), done: h('span', { class: 'badge ok' }, DOC_LABEL[doc.doc_type] || 'Read'), failed: h('span', { class: 'badge bad', title: doc.error || '' }, 'Failed') }[doc.status] || h('span', { class: 'badge' }, 'Not scanned');
    if (doc.status === 'processing') {
      card.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, doc.name), h('span', { class: 'small muted', 'data-prog-label': doc.id }, progressLabel(doc.id))),
        progressBar(doc.id));
      continue;
    }
    card.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, doc.name), badge,
      h('button', { class: 'small', onclick: () => { S.viewerDocId = doc.id; switchTab('fill'); } }, 'View'),
      doc.status === 'done' && !['photo', 'signature'].includes(doc.doc_type) ? h('button', { class: 'small', disabled: S.scanning, title: 'Read this document once more', onclick: () => {
        if (confirm(`Read ${doc.name} again? It is charged like a new scan.`)) startScan(doc);
      } }, 'Scan again') : null,
      h('button', { class: 'small', title: 'Delete', onclick: async () => {
        if (!confirm(`Delete ${doc.name}?`)) return;
        await S.store.deleteDocument(doc);
        S.docs = S.docs.filter((d) => d.id !== doc.id);
        renderCustomerBar(); render();
      } }, '✕')));
  }
  for (const file of S.pending) {
    card.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, file.name), h('span', { class: 'badge' }, 'Not scanned'),
      h('button', { class: 'small', title: 'Remove', onclick: () => { S.pending = S.pending.filter((f) => f !== file); render(); } }, '✕')));
  }

  const todo = S.pending.length + S.docs.filter((d) => d.status !== 'done').length;
  if (!c.consent_at) {
    card.append(consentLine(S, 'The customer agreed that this shop may keep their details and documents to fill their forms.', () => keepNew().catch((e) => toast('Not saved: ' + e.message, 5000))));
  }
  card.append(h('div', { class: 'row end', style: 'margin-top:8px' }, h('button', {
    class: 'primary', disabled: S.scanning || !todo,
    onclick: () => startScan(),
  }, S.scanning ? 'Scanning…' : !todo ? (S.docs.length ? 'All documents scanned' : '2. Scan with AI') : `2. Scan with AI (${todo} document${todo === 1 ? '' : 's'})`)));
  if (S.scanNote) card.append(h('div', { class: 'notice small' }, S.scanNote));
  if (S.needPlan) card.append(planNotice());
  if (S.conflicts.length) {
    card.append(h('div', { class: 'notice small' }, h('strong', {}, 'Documents disagree on these. The first value was kept:'),
      S.conflicts.map((x) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${x.f.label}: kept "${x.cur}", ${x.doc.name} says "${x.val}"`),
        h('button', { class: 'small', onclick: async () => {
          await mergeFields(x.doc, [x.f], { force: true });
          S.conflicts = S.conflicts.filter((y) => y !== x);
          render();
        } }, 'Use this')))));
  }
  return card;
}

function dropZone(text, onFiles) {
  const picker = h('input', { type: 'file', multiple: true, accept: '.pdf,.docx,.txt,image/*', hidden: true, onchange: () => onFiles(Array.from(picker.files)) });
  const drop = h('div', { class: 'drop' }, text, h('button', { onclick: () => picker.click() }, 'choose files'), picker);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); onFiles(Array.from(e.dataTransfer.files)); });
  return drop;
}

async function addFiles(files) {
  if (!files.length) return;
  S.pending.push(...files);
  render();
  if (S.customer?.id || S.consent) await keepNew().catch((e) => toast('Not saved: ' + e.message, 5000));
}

async function fileFor(doc) {
  if (S.files.has(doc.id)) return S.files.get(doc.id);
  const f = await S.store.getBlob(doc);
  const file = f instanceof File ? f : new File([f], doc.name, { type: doc.mime || f.type });
  S.files.set(doc.id, file);
  return file;
}

// ---------- saving by itself ----------
// The line that the customer (o = S) or customers (o = S.bulk) agreed. It sits
// at the Scan button; red when that is pressed without it.
function consentLine(o, text, onTick) {
  const box = h('input', { type: 'checkbox', checked: o.consent, onchange: () => {
    o.consent = box.checked; o.consentBad = false;
    line.classList.remove('bad'); box.removeAttribute('aria-invalid');
    if (box.checked) onTick?.();
  } });
  const line = h('div', { class: o.consentBad ? 'consent bad' : 'consent' }, h('label', {}, box, h('span', {}, text)), h('div', { class: 'consent-error', role: 'alert' }, 'Tick this box first.'));
  return line;
}
function hasConsent(o, look = true) {
  if (o.consent) return true;
  o.consentBad = true;
  const line = $view.querySelector('.consent');
  line?.classList.add('bad');
  line?.querySelector('input').setAttribute('aria-invalid', 'true');
  if (look) { line?.scrollIntoView?.({ block: 'center' }); line?.querySelector('input').focus(); }
  return false;
}

function saveNote(text, cls = 'muted') {
  S.saveNote = { text, cls };
  const n = $view.querySelector('.save-note');
  if (n) { n.textContent = text; n.className = 'save-note small ' + cls; }
}

let saving = Promise.resolve(), saveTimer = null;
// Save S.customer as it is now, one save at a time. What is typed meanwhile stays.
function saveCustomer() {
  clearTimeout(saveTimer); saveTimer = null;
  return (saving = saving.catch(() => {}).then(async () => {
    const sent = S.customer, visit = S.visit;
    if (!sent) return;
    saveNote('Saving…');
    let got;
    try { got = await S.store.saveCustomer(sent, S.cfg); } catch (e) {
      if (S.visit === visit) {
        saveNote(`Not saved (${e.message}). Trying again…`, 'bad');
        saveTimer = setTimeout(() => saveCustomer().catch(() => {}), 5000);
      }
      throw e;
    }
    if (S.visit !== visit) return; // another customer was opened
    S.customer = S.customer === sent ? got : { ...got, profile: S.customer.profile, sources: S.customer.sources };
    if (!saveTimer) saveNote('✓ All changes saved', 'ok');
    if (!sent.id) {
      await chrome.storage.session.set({ eafLastCustomer: got.id });
      $view.querySelector('.consent')?.remove();
      $view.querySelectorAll('[data-saved-only]').forEach((n) => { n.hidden = false; });
    }
    if (!sent.id || nameOf(sent) !== S.savedName) { S.savedName = nameOf(sent); renderCustomerBar(); }
  }));
}
// A detail was typed or chosen: keep it, and save when the typing pauses.
function editDetail(key, value) {
  const c = S.customer;
  const sources = { ...(c.sources || {}) };
  if (sources[key]) sources[key] = { ...sources[key], confidence: 1, guess: '' }; // checked by the operator: no longer an AI guess
  S.customer = { ...c, profile: { ...(c.profile || {}), [key]: value }, sources };
  if (!c.consent_at) {
    if (!hasConsent(S, false)) { saveNote('Not saved yet: tick the box that the customer agreed.', 'bad'); return; }
    S.customer.consent_at = new Date().toISOString();
  }
  saveNote('Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveCustomer().catch(() => {}), 800);
}
// Before leaving this customer.
const finishSaving = () => (saveTimer ? saveCustomer() : saving).catch(() => {});

async function ensureSaved() {
  if (S.customer.id && S.customer.consent_at) { await finishSaving(); return true; }
  if (!hasConsent(S)) return false;
  S.customer = { ...S.customer, consent_at: S.customer.consent_at || new Date().toISOString() };
  await saveCustomer();
  return true;
}

let uploading = Promise.resolve();
// Put the added files into the account.
function uploadPending() {
  return (uploading = uploading.catch(() => {}).then(async () => {
    const id = S.customer?.id;
    while (id && S.customer?.id === id && S.pending.length) {
      const file = S.pending[0];
      const doc = await S.store.addDocument(id, file, {}, S.cfg);
      if (S.customer?.id !== id) return;
      S.pending = S.pending.filter((f) => f !== file);
      S.files.set(doc.id, file);
      S.docs.push(doc);
    }
  }));
}
// Added files and typed details of a new customer are saved as soon as the box is ticked.
async function keepNew() {
  if (!S.pending.length && !Object.values(S.customer?.profile || {}).some((v) => textOf(v))) return;
  if (!S.customer.id && !(await ensureSaved())) return;
  await uploadPending();
  renderCustomerBar(); render();
}

// ---------- scan progress ----------
// Providers don't report progress, so each bar eases toward 95% over the usual
// reading time for that kind of file, and jumps to 100% when the answer arrives.
const EXPECT_S = { pdf: 20, image: 14, docx: 8, text: 6 };
const AT_ONCE = 6; // ponytail: fixed pool size; raise it if the AI account's rate limit allows
function pctOf(id) {
  if (id === 'all') {
    const ids = [...S.progress.keys()];
    return ids.length ? ids.reduce((sum, i) => sum + pctOf(i), 0) / ids.length : 0;
  }
  const p = S.progress.get(id);
  if (!p?.start) return 0;
  if (p.end) return 100;
  return 95 * (1 - Math.exp(-(Date.now() - p.start) / 1000 / p.expect));
}
function progressLabel(id) {
  if (id === 'all') {
    const all = [...S.progress.values()];
    const done = all.filter((p) => p.end).length;
    return `Reading ${all.length} document${all.length === 1 ? '' : 's'}${all.length > AT_ONCE ? `, ${AT_ONCE} at a time` : ' at the same time'} · ${done} done · ${Math.round((Date.now() - S.progress.t0) / 1000)}s`;
  }
  const p = S.progress.get(id);
  return !p ? '' : p.start ? `Reading… ${Math.round((Date.now() - p.start) / 1000)}s` : 'Waiting…';
}
function progressBar(id, big = false) {
  return h('div', { class: big ? 'prog big' : 'prog', 'data-prog': id }, h('div', { style: `width:${pctOf(id)}%` }));
}
function tickProgress() { // updates the bars in place, without re-rendering
  for (const el of $view.querySelectorAll('[data-prog]')) el.firstChild.style.width = pctOf(el.dataset.prog) + '%';
  for (const el of $view.querySelectorAll('[data-prog-label]')) el.textContent = progressLabel(el.dataset.progLabel);
}

// Read items ({ id, file, doc? }) AT_ONCE at a time, with progress bars.
// onEach(item, result, error) runs as each one finishes. Returns seconds taken.
async function readMany(items, onEach) {
  S.progress = new Map(items.map((it) => [it.id, { expect: EXPECT_S[kindOf(it.file)] || 14 }]));
  S.progress.t0 = Date.now();
  S.scanning = true; S.needPlan = false;
  const ticker = setInterval(tickProgress, 250);
  render();
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const it = items[next++];
      const p = S.progress.get(it.id);
      p.start = Date.now();
      let r = null, err = '';
      try {
        if (S.needPlan) throw new Error('A plan is needed to read this.'); // don't send the rest for nothing
        r = await readDocument(S.store, it.file, { again: it.again });
      } catch (e) { err = e.message || String(e); if (e.code === 'pay') S.needPlan = true; }
      p.end = Date.now();
      await onEach(it, r, err);
      render();
    }
  };
  try { await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker)); }
  finally { clearInterval(ticker); S.scanning = false; }
  await refreshAccount();
  return Math.round((Date.now() - S.progress.t0) / 1000);
}

const startScan = (again) => scanAll(again).catch((e) => { S.scanning = false; toast(e.message, 5000); render(); });

// Read every unread document. Each one's details go into the profile as soon
// as it is read: empty details are filled, differing ones listed.
// again: read only this document, once more.
async function scanAll(again) {
  if (!(await ensureSaved())) return;
  if (!again) await uploadPending();
  S.conflicts = []; S.scanNote = '';
  const todo = again ? [again] : S.docs.filter((d) => d.status !== 'done');
  todo.forEach((d) => { d.status = 'processing'; });
  renderCustomerBar();
  const items = await Promise.all(todo.map(async (doc) => ({ id: doc.id, doc, again: !!again, file: await fileFor(doc) })));
  let added = 0, failed = 0, lastError = '', free = 0, unsaved = '';
  let merging = Promise.resolve(); // one profile save at a time
  const secs = await readMany(items, async ({ doc }, r, err) => {
    if (r) {
      Object.assign(doc, { doc_type: (!again && doc.doc_type) || r.doc_type, text: r.text, fields: r.fields, details: r.details, boxes: r.boxes || null, answer_id: r.answer_id, status: 'done', error: '' });
      if (r.saved) free++;
    } else {
      failed++; lastError = err;
      Object.assign(doc, { status: again ? 'done' : 'failed', error: err }); // a failed second read keeps the first
    }
    await S.store.updateDocument(doc).catch((e) => { unsaved = e.message; }); // first, so that nothing below can lose it
    if (r) await (merging = merging.then(async () => { added += await mergeFields(doc, r.fields); }).catch((e) => { unsaved = e.message; }));
  });
  const ok = todo.length - failed;
  const made = await autoCrop(S.customer.id, S.docs);
  S.scanNote = `Added ${added} detail${added === 1 ? '' : 's'} from ${ok} document${ok === 1 ? '' : 's'} in ${secs}s.`
    + (free ? ` ${free} had been read before: not charged.` : '')
    + (unsaved ? ` Could not save everything (${unsaved}). Check the internet, close and open this panel, then scan again: it is not charged twice.` : '')
    + (made.length ? ` Cut out the ${made.map((d) => d.doc_type).join(' and ')} from the documents: check ${made.length === 1 ? 'it' : 'them'} in View.` : '')
    + (failed ? ` ${failed} failed: ${lastError}` : ' Check them below.');
  renderCustomerBar(); render();
}

// Merge one document's fields into a customer's profile (pure: returns the new
// profile). Empty details are filled. A printed value replaces one the AI only
// spelled from the other script or guessed (low confidence); other differences
// come back as conflicts and the first value stays. keys: only these keys.
// force: the operator chose this document's values.
const asPair = (v) => (typeof v === 'object' && v ? { en: v.en || '', hi: v.hi || '' } : { en: v || '', hi: '' });
function mergeInto(c, doc, fields, { force = false, keys = null } = {}) {
  const profile = { ...(c.profile || {}) }, sources = { ...(c.sources || {}) }, conflicts = [];
  let added = 0;
  for (const f of fields) {
    const def = KEY_MAP[f.key];
    if (!def || def.file || (keys && !keys.has(f.key))) continue;
    if (f.key === 'aadhaar' && (f.value_en || f.value_hi).replace(/\D/g, '').length !== 12) continue; // masked Aadhaar: not fillable
    const src = sources[f.key];
    const old = def.bilingual ? asPair(profile[f.key]) : { en: textOf(profile[f.key]) };
    const nu = def.bilingual ? { en: f.value_en, hi: f.value_hi } : { en: f.value_en || f.value_hi };
    const weak = (src?.confidence ?? 1) < 0.7 && f.confidence >= 0.7;
    let guess = (src?.guess || '').split(' ').filter(Boolean);
    const next = { ...old };
    let changed = false;
    for (const s of Object.keys(nu)) {
      const val = nu[s];
      if (!val) continue;
      const newGuess = f.guessed === s, oldGuess = guess.includes(s);
      if (!old[s] || force || ((oldGuess || weak) && !newGuess)) {
        if (old[s] === val && oldGuess === newGuess) continue;
        next[s] = val; changed = true;
        guess = guess.filter((g) => g !== s).concat(newGuess ? [s] : []);
      } else if (s === 'en' && !newGuess && !oldGuess && norm(old[s]) !== norm(val)) {
        conflicts.push({ doc, f, cur: old[s], val });
      }
    }
    if (!changed) continue;
    profile[f.key] = def.bilingual ? next : next.en;
    sources[f.key] = { doc_id: doc.id, doc_name: doc.name, confidence: f.confidence, guess: guess.join(' ') };
    added++;
  }
  return { profile, sources, added, conflicts };
}

async function mergeFields(doc, fields, opts) {
  const m = mergeInto(S.customer, doc, fields, opts);
  S.conflicts.push(...m.conflicts);
  if (m.added) {
    S.customer = { ...S.customer, profile: m.profile, sources: m.sources };
    await saveCustomer();
  }
  return m.added;
}

// Save a picture made here (cropped, cut out, converted) as a customer document.
async function addDoc(customerId, blob, name, doc_type = '', derived_from = '') {
  const file = new File([blob], name, { type: blob.type });
  const doc = await S.store.addDocument(customerId, file, {}, S.cfg);
  Object.assign(doc, { doc_type, status: doc_type ? 'done' : 'uploaded', derived_from });
  await S.store.updateDocument(doc);
  if (customerId === S.customer?.id) { S.files.set(doc.id, file); S.docs.push(doc); renderCustomerBar(); }
  return doc;
}
function addToCustomer(blob, name, doc_type, derived_from) {
  if (!S.customer?.id) { toast('Choose a saved customer first'); return null; }
  return addDoc(S.customer.id, blob, name, doc_type, derived_from);
}

// No photo or signature uploaded? Cut them out of a document the AI found them
// on (Aadhaar first, then PAN, voter ID, marksheet…).
async function autoCrop(customerId, docs) {
  const made = [];
  for (const want of ['photo', 'signature']) {
    if (docs.some((d) => d.doc_type === want)) continue;
    const src = docs.filter((d) => d.status === 'done' && d.boxes?.[want]).sort((a, b) => docTypeRank(a.doc_type) - docTypeRank(b.doc_type))[0];
    if (!src) continue;
    try {
      const blob = await cropToBox(await fileFor(src), src.boxes[want]);
      made.push(await addDoc(customerId, blob, `${want === 'photo' ? 'Photo' : 'Signature'} from ${src.name.replace(/\.[^.]+$/, '')}.jpg`, want, src.id));
    } catch (e) { console.warn('auto crop', e); }
  }
  return made;
}

// ---------- add many customers at once ----------
// Drop everything, AI reads each document, then works out whose it is; the
// operator checks the grouping and saves one customer per person.
// A document in several groups (Jan Aadhaar, ration card) gives only family details.
const SHARED_KEYS = new Set(['jan_aadhaar', 'ration_card', 'religion', 'caste', 'category', ...KEYS.filter((k) => k.group === 'address').map((k) => k.key)]);
const bulkItem = (id) => S.bulk.items.find((it) => it.id === id);
const docTypeRank = (t) => { const i = DOC_TYPES.findIndex((d) => d.id === t); return i < 0 ? 99 : i; }; // Aadhaar first

function groupProfile(g, base = { profile: {}, sources: {} }, docOf = (it) => ({ id: it.id, name: it.file.name })) {
  const shared = (id) => S.bulk.groups.filter((x) => x.ids.includes(id)).length > 1;
  const ids = [...g.ids].sort((a, b) => shared(a) - shared(b) || docTypeRank(bulkItem(a).r.doc_type) - docTypeRank(bulkItem(b).r.doc_type));
  let c = base;
  for (const id of ids) {
    const it = bulkItem(id);
    c = { ...c, ...mergeInto(c, docOf(it), it.r.fields, { keys: shared(id) ? SHARED_KEYS : null }) };
  }
  return { c, ids, shared };
}

// An already saved customer that is clearly the same person.
function findExisting(customers, p, ids) {
  const name = norm(textOf(p.full_name)), mob = String(p.mobile || '').replace(/\D/g, '').slice(-10);
  const l4 = ids.flatMap((id) => bulkItem(id).r.fields).filter((f) => f.key === 'aadhaar').map((f) => String(f.value_en || f.value_hi).replace(/\D/g, '').slice(-4)).find((x) => x.length === 4);
  return customers.find((c) => (mob && String(c.mobile || '').replace(/\D/g, '').slice(-10) === mob)
    || (name && norm(c.full_name_en) === name && ((p.dob && c.profile?.dob === p.dob) || (l4 && c.aadhaar_last4 === l4))));
}

async function bulkRead() {
  const B = S.bulk;
  if (!hasConsent(B)) return;
  const todo = B.items.filter((it) => !it.r);
  if (todo.length) {
    const secs = await readMany(todo, (it, r, err) => { it.r = r; it.error = err; });
    B.note = `Read ${todo.filter((it) => it.r).length} of ${todo.length} documents in ${secs}s.`;
    const free = todo.filter((it) => it.r?.saved).length;
    if (free) B.note += ` ${free} had been read before: not charged.`;
  }
  const ok = B.items.filter((it) => it.r);
  if (!ok.length) { B.note += ' Nothing could be read.'; render(); return; }
  B.note += ' Working out whose document is whose…';
  render();
  let groups;
  try {
    groups = await groupDocuments(S.store, ok.map((it) => ({ name: it.file.name, doc_type: it.r.doc_type, fields: it.r.fields })));
    B.note = B.note.replace(' Working out whose document is whose…', ` Found ${groups.length} customer${groups.length === 1 ? '' : 's'}. Check them, move any document that is in the wrong place, then save.`);
  } catch (e) {
    groups = ok.map((_, i) => [i]);
    B.note = `Could not group the documents (${e.message}). Each one is shown on its own: move them together, then save.`;
  }
  B.groups = groups.map((g) => ({ ids: g.map((i) => ok[i].id), target: '' }));
  const customers = await S.store.listCustomers('');
  for (const g of B.groups) g.target = findExisting(customers, groupProfile(g).c.profile, g.ids)?.id || '';
  B.customers = customers;
  render();
}

async function bulkSave() {
  const B = S.bulk;
  const groups = B.groups.filter((g) => g.ids.length);
  B.saving = true; render();
  const saved = [];
  try {
    for (const g of groups) {
      let c = g.target ? await S.store.getCustomer(g.target) : null;
      c ||= await S.store.saveCustomer({ profile: {}, sources: {}, consent_at: new Date().toISOString() }, S.cfg);
      const docs = {}; // store a copy of each document under this customer
      for (const id of g.ids) {
        const it = bulkItem(id);
        const doc = await S.store.addDocument(c.id, it.file, {}, S.cfg);
        Object.assign(doc, { doc_type: it.r.doc_type, text: it.r.text, fields: it.r.fields, details: it.r.details, boxes: it.r.boxes || null, answer_id: it.r.answer_id, status: 'done' });
        docs[id] = await S.store.updateDocument(doc);
      }
      const { c: merged } = groupProfile(g, c, (it) => docs[it.id]);
      c = await S.store.saveCustomer({ ...merged, consent_at: c.consent_at || new Date().toISOString() }, S.cfg);
      await autoCrop(c.id, await S.store.listDocuments(c.id));
      saved.push({ id: c.id, name: nameOf(c) || 'Unnamed customer', docs: g.ids.length, existing: !!g.target });
    }
  } finally { B.saving = false; }
  B.saved = saved;
  renderCustomerBar(); render();
}

function bulkView() {
  const B = S.bulk;
  const card = h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { class: 'grow' }, 'Add many customers at once'),
    h('button', { class: 'small', disabled: S.scanning || B.saving, onclick: () => { S.bulk = null; render(); } }, 'Close')));

  if (B.saved) {
    card.append(h('p', {}, `Saved ${B.saved.length} customer${B.saved.length === 1 ? '' : 's'}. Pick one to fill a form:`),
      ...B.saved.map((x) => h('div', { class: 'list-item', onclick: async () => { S.bulk = null; await selectCustomer(x.id, false); switchTab('fill'); } },
        h('div', { class: 'grow' }, x.name, h('div', { class: 'muted small' }, `${x.docs} document${x.docs === 1 ? '' : 's'}${x.existing ? ' · added to an existing customer' : ' · new'}`)),
        h('span', { class: 'badge ok' }, 'Fill a form →'))),
      h('p', { class: 'muted small' }, 'They are also in the customer list at the top of every screen.'));
    return card;
  }

  if (!B.groups) {
    card.append(h('p', { class: 'muted small' }, 'Drop all the documents of all your customers here: Aadhaar, Jan Aadhaar, PAN, marksheets, photos, signatures, PDFs. The AI reads each one, works out whose it is, and makes one profile per person.'),
      dropZone('Drop documents of many customers here, or ', (files) => {
        B.items.push(...files.map((file, i) => ({ id: `b${Date.now()}-${B.items.length + i}`, file, r: null, error: '' })));
        render();
      }));
    if (S.scanning) card.append(h('div', { class: 'scan-all' }, h('div', { class: 'small', 'data-prog-label': 'all' }, progressLabel('all')), progressBar('all', true)));
    for (const it of B.items) {
      if (S.progress.has(it.id) && !S.progress.get(it.id).end && S.scanning) {
        card.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, it.file.name), h('span', { class: 'small muted', 'data-prog-label': it.id }, progressLabel(it.id))), progressBar(it.id));
        continue;
      }
      card.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, it.file.name),
        it.r ? h('span', { class: 'badge ok' }, DOC_LABEL[it.r.doc_type] || 'Read') : it.error ? h('span', { class: 'badge bad', title: it.error }, 'Failed') : h('span', { class: 'badge' }, 'Not read'),
        S.scanning ? null : h('button', { class: 'small', title: 'Remove', onclick: () => { B.items = B.items.filter((x) => x !== it); render(); } }, '✕')));
    }
    const n = B.items.filter((it) => !it.r).length;
    card.append(consentLine(B, 'These customers agreed that this shop may keep their details and documents to fill their forms.'));
    card.append(h('div', { class: 'row end', style: 'margin-top:8px' }, h('button', {
      class: 'primary', disabled: S.scanning || !B.items.length,
      onclick: () => bulkRead().catch((e) => { S.scanning = false; toast(e.message, 5000); render(); }),
    }, S.scanning ? 'Reading…' : n ? `Read all and make profiles (${n} document${n === 1 ? '' : 's'})` : 'Make profiles')));
    if (B.note) card.append(h('div', { class: 'notice small' }, B.note));
    if (S.needPlan) card.append(planNotice());
    return card;
  }

  // review the grouping
  card.append(h('div', { class: 'notice small' }, B.note));
  if (S.needPlan) card.append(planNotice());
  const failed = B.items.filter((it) => !it.r);
  if (failed.length) card.append(h('p', { class: 'small muted' }, `Left out (could not be read): ${failed.map((it) => it.file.name).join(', ')}`));
  const groups = B.groups.filter((g) => g.ids.length);
  const titles = groups.map((g, i) => nameOf(groupProfile(g).c) || `Person ${i + 1}`);
  groups.forEach((g, gi) => {
    const { c, shared } = groupProfile(g);
    const p = c.profile;
    const match = g.target && B.customers.find((x) => x.id === g.target);
    const box = h('div', { class: 'card' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, titles[gi]), match ? h('span', { class: 'badge warn' }, 'Already saved') : h('span', { class: 'badge ok' }, 'New')),
      h('div', { class: 'muted small' }, [textOf(p.full_name) && asPair(p.full_name).hi, p.dob && 'DOB ' + p.dob, textOf(p.father_name) && 'Father ' + textOf(p.father_name), textOf(p.husband_name) && 'Husband ' + textOf(p.husband_name), p.mobile, textOf(p.village_city)].filter(Boolean).join(' · ')));
    if (match) {
      const t = h('select', { onchange: () => { g.target = t.value; render(); } }, h('option', { value: match.id }, `Add to the saved customer ${match.full_name_en || match.full_name_hi || ''}`), h('option', { value: '' }, 'Save as a new customer'));
      t.value = g.target;
      box.append(t);
    }
    for (const id of g.ids) {
      const it = bulkItem(id);
      const move = h('select', { class: 'small', title: 'Move this document', onchange: () => {
        g.ids = g.ids.filter((x) => x !== id);
        if (move.value === 'new') B.groups.push({ ids: [id], target: '' });
        else if (move.value !== 'out') { const to = groups[Number(move.value)]; if (!to.ids.includes(id)) to.ids.push(id); }
        render();
      } }, h('option', { value: String(gi) }, 'Move to…'), groups.map((_, j) => j === gi ? null : h('option', { value: String(j) }, titles[j])),
      h('option', { value: 'new' }, 'A new person'), h('option', { value: 'out' }, 'Leave out'));
      box.append(h('div', { class: 'row' }, h('span', { class: 'grow small' }, it.file.name), h('span', { class: 'badge' }, DOC_LABEL[it.r.doc_type] || 'Other'),
        shared(id) ? h('span', { class: 'badge', title: 'In more than one person: only family details (address, Jan Aadhaar, caste) are taken from it' }, 'Family') : null, move));
    }
    card.append(box);
  });
  card.append(h('div', { class: 'row end' }, h('button', { class: 'primary', disabled: B.saving || !groups.length, onclick: () => bulkSave().catch((e) => { B.saving = false; toast(e.message, 5000); render(); }) },
    B.saving ? 'Saving…' : `Save ${groups.length} customer${groups.length === 1 ? '' : 's'}`)));
  return card;
}

// All the details, grouped and editable. Closed until there is something to check.
function detailsEditor() {
  const c = S.customer;
  const inputs = {};
  const filled = Object.values(c.profile || {}).filter((v) => textOf(v)).length;
  const box = h('details', { class: 'card', open: filled > 0 },
    h('summary', {}, h('strong', {}, filled ? `3. Check the details (${filled} filled)` : 'Or type the details yourself')));
  for (const g of GROUPS) {
    const keys = KEYS.filter((k) => k.group === g.id && !k.derived && !k.file);
    box.append(h('h4', {}, g.title));
    const grid = h('div', { class: 'grid2' });
    for (const k of keys) {
      const v = c.profile?.[k.key];
      const src = c.sources?.[k.key];
      const srcLink = src ? h('span', { class: 'source', title: 'Show the document this came from', onclick: () => { S.viewerDocId = src.doc_id; switchTab('fill'); } }, ' from ' + src.doc_name) : null;
      const low = src && (src.confidence ?? 1) < 0.7 ? h('span', { class: 'badge warn', title: 'Blurred, handwritten or worked out by the AI: check it' }, 'check') : null;
      const spelt = (s) => src?.guess?.includes(s) ? h('span', { class: 'badge warn', title: 'Not printed in this script on any document: the AI wrote it from the other script. Check the spelling.' }, 'AI spelling') : null;
      if (k.bilingual) {
        const en = h('input', { type: 'text', value: (v && v.en) || (typeof v === 'string' ? v : '') });
        const hi = h('input', { type: 'text', value: (v && v.hi) || '', lang: 'hi', placeholder: 'हिंदी' });
        inputs[k.key] = { en, hi };
        grid.append(h('div', { class: 'field' }, h('label', {}, k.label, low, spelt('en'), srcLink), en), h('div', { class: 'field' }, h('label', {}, k.label + ' (हिंदी)', spelt('hi')), hi));
      } else if (k.options) {
        const sel = h('select', {}, h('option', { value: '' }, '—'), k.options.map((o) => h('option', { value: o }, o)));
        sel.value = k.options.find((o) => norm(o) === norm(v)) || '';
        inputs[k.key] = sel;
        grid.append(h('div', { class: 'field' }, h('label', {}, k.label, low, srcLink), sel));
      } else {
        const inp = h('input', { type: 'text', value: v || '', placeholder: k.type === 'date' ? 'DD/MM/YYYY' : '' });
        inputs[k.key] = inp;
        grid.append(h('div', { class: 'field' }, h('label', {}, k.label, low, k.key === 'aadhaar' && !S.cfg.keepFullAadhaar ? h('span', { class: 'muted small' }, ' (kept until the browser closes)') : null, srcLink), inp));
      }
    }
    box.append(grid);
  }
  for (const [key, inp] of Object.entries(inputs)) {
    const both = inp.en ? [inp.en, inp.hi] : [inp];
    const kept = () => editDetail(key, inp.en ? (inp.en.value.trim() || inp.hi.value.trim() ? { en: inp.en.value.trim(), hi: inp.hi.value.trim() } : '') : inp.value.trim());
    // an Aadhaar number only when complete: a half typed one would be stored unmasked
    for (const n of both) n.addEventListener(key === 'aadhaar' ? 'change' : 'input', kept);
  }
  box.append(h('div', { class: 'row end save-row' },
    h('div', { class: 'save-note small ' + (S.saveNote?.cls || 'muted'), role: 'status' }, S.saveNote?.text || 'Changes are saved by themselves.'),
    h('button', { class: 'danger', hidden: !c.id, 'data-saved-only': true, onclick: async () => {
      if (!confirm('Delete this customer and all their documents? This cannot be undone.')) return;
      clearTimeout(saveTimer); saveTimer = null;
      await saving.catch(() => {});
      await S.store.deleteCustomer(S.customer.id);
      S.visit++; S.saveNote = null;
      S.customer = null; S.docs = [];
      await chrome.storage.session.remove('eafLastCustomer');
      renderCustomerBar(); render(); toast('Customer deleted');
    } }, 'Delete customer')));
  return box;
}

// ---------- fill ----------
let scanTimer = null;
function scheduleScan(ms = 700) {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => scanActiveTab().catch((e) => console.warn(e)), ms);
}

async function bg(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r || !r.ok) throw new Error(r ? r.error : 'No answer from the extension');
  return r.result;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function scanActiveTab() {
  if (!S.session) return;
  const tab = await activeTab();
  if (!tab || !/^https?:|^file:/.test(tab.url || '')) {
    S.tabId = tab?.id ?? null; S.scans = []; S.rows = [];
    if (S.tab === 'fill') renderFill();
    return;
  }
  if (S.tabId !== tab.id) S.historyRow = null;
  S.tabId = tab.id;
  const scans = await bg({ type: 'eaf:scan', tabId: tab.id });
  S.scans = scans;
  S.lastScanAt = Date.now();
  await buildRows();
  if (S.tab === 'fill') renderFill();
  // fill as much as possible: ask AI once per form about fields the rules could not place
  const fresh = scans.filter((sc) => !S.asked.has(sc.fingerprint));
  if (fresh.length && S.rows.some((r) => !r.key && !r.locked && !r.missing)) {
    fresh.forEach((sc) => S.asked.add(sc.fingerprint));
    aiMatch(true).catch((e) => console.warn(e));
  }
}

async function templateFor(scan) {
  if (!S.templates.has(scan.fingerprint)) S.templates.set(scan.fingerprint, await S.store.getTemplate(scan.fingerprint).catch(() => ({})));
  return S.templates.get(scan.fingerprint);
}

// An uploaded photo beats one cut out of a document.
function photoDocFor(key) {
  const want = key === 'signature' ? 'signature' : 'photo';
  return S.docs.filter((d) => d.doc_type === want).sort((a, b) => !!a.derived_from - !!b.derived_from)[0] || null;
}
// "Upload caste certificate" -> the customer's caste certificate (longest matching word wins).
function docForUpload(f) {
  const t = ` ${f.label} ${f.name} ${f.hint || ''} `.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ');
  let best = null, len = 0;
  for (const d of DOC_TYPES) for (const w of d.words || []) if (w.length > len && t.includes(` ${w} `)) { best = d.id; len = w.length; }
  if (best === 'photo' || best === 'signature') return photoDocFor(best);
  return best ? S.docs.find((d) => d.doc_type === best && !d.derived_from) || null : null;
}
const uploadable = (d) => ['image', 'pdf'].includes(kindOf(d));

// Point a row at a detail of a document ({ doc, d }).
function useDetail(r, { doc, d }, how) {
  const value = detailValue(r.field, d);
  Object.assign(r, { key: detailKey(doc, d), how, value, alts: [], note: value ? '' : `The document says "${d.value}"`, source: { doc_id: doc.id, doc_name: doc.name }, low: false, include: !!value && !r.locked && !r.field.disabled });
}

async function buildRows() {
  const profile = S.customer?.profile || {};
  const rows = [];
  for (const scan of S.scans) {
    const tpl = await templateFor(scan);
    const details = matchDetails(scan.fields, S.docs);
    for (const f of scan.fields) {
      const m = matchField(f, tpl);
      const learned = isDetailKey(m?.key || '') ? findDetail(m.key, S.docs) : null;
      const key = isDetailKey(m?.key || '') ? '' : m?.key || '';
      const v = key ? valueFor(f, key, profile) : null;
      const fileDoc = f.type !== 'file' ? null : key ? photoDocFor(key) : docForUpload(f);
      const src = key && S.customer?.sources?.[key];
      const locked = !!f.sensitive || f.readonly;
      rows.push({
        frameId: scan.frameId, scan, field: f, key, how: m?.how || '',
        value: v ? v.value : '', alts: v?.alts || [], note: v?.note || '',
        fileDocId: fileDoc?.id || '', source: src || null,
        low: (src?.confidence ?? 1) < 0.7 || !!(v && src?.guess?.includes(v.lang)),
        include: !locked && !f.disabled && (f.type === 'file' ? !!fileDoc : !!(v && v.value !== '')),
        locked, status: '', statusNote: '',
      });
      const row = rows.at(-1), found = learned || details.get(f.fid);
      if (row.value !== '' || f.type === 'file' || !found) continue; // the profile comes first
      if (found.d) useDetail(row, found, learned ? 'template' : 'detail');
      else if (!key) { row.note = found.note; row.missing = !!found.missing; }
    }
  }
  S.rows = rows;
}

function rowFor(fid, frameId) { return S.rows.find((r) => r.field.fid === fid && r.frameId === frameId); }

function keyOptions(field) {
  const opts = KEYS.filter((k) => (field.type === 'file') === !!k.file);
  return [h('option', { value: '' }, '— not matched —'), ...opts.map((k) => h('option', { value: k.key }, k.label))];
}

async function renderFill() {
  if (S.tab !== 'fill') return;
  if (S.viewerCleanup) { try { S.viewerCleanup(); } catch (_) {} S.viewerCleanup = null; }
  $view.replaceChildren();
  const top = h('div', { class: 'pane-top' });
  const bottom = h('div', { class: 'pane-bottom' });
  const divider = h('div', { class: 'divider', title: 'Drag to resize' });
  const split = h('div', { class: 'split' }, top, divider, bottom);
  $view.append(split);
  divider.addEventListener('pointerdown', (e) => {
    const startY = e.clientY, startH = top.getBoundingClientRect().height;
    const move = (ev) => { top.style.flex = '0 0 ' + Math.max(100, startH + ev.clientY - startY) + 'px'; };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  });

  // ---- top: form fields ----
  if (!S.scans.length) {
    top.append(h('p', { class: 'muted' }, 'Open the form page, then press Scan. New steps are picked up by themselves.'), h('button', { class: 'primary', onclick: () => scanActiveTab() }, 'Scan this page'));
  } else {
    if (!S.customer) top.append(h('div', { class: 'notice' }, 'Choose a customer to fill this form.'));
    const s0 = S.scans[0];
    const total = S.rows.length;
    const ready = S.rows.filter((r) => r.include).length;
    const unmatched = S.rows.filter((r) => !r.key && !r.locked && !r.missing);
    top.append(h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('strong', {}, s0.title || s0.host), h('div', { class: 'muted small' }, `${s0.host}${s0.stepHint ? ' · ' + s0.stepHint : ''} · ${total} fields · ${ready} ready`)),
      h('button', { onclick: () => scanActiveTab() }, 'Rescan')));
    const table = h('table', { class: 'fill' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Field on the page'), h('th', {}, 'Value'), h('th', {}, '')));
    for (const r of S.rows) table.append(fillRow(r));
    top.append(table);
    const fillBtn = h('button', { class: 'primary', disabled: !S.customer, onclick: () => doFill().catch((e) => toast(e.message, 5000)) }, 'Fill ticked fields');
    const rejected = S.rows.filter((r) => r.status === 'rejected');
    top.append(h('div', { class: 'row end', style: 'margin-top:6px' },
      unmatched.length ? h('button', { onclick: () => aiMatch().catch((e) => toast(e.message)) }, `Ask AI about ${unmatched.length} unmatched`) : null,
      rejected.length && S.cfg.trustedTyping !== 'off' ? h('button', { onclick: () => trustedRetry().catch((e) => toast(e.message, 5000)) }, `Type ${rejected.length} with real keys`) : null,
      h('button', { onclick: () => bg({ type: 'eaf:undo', tabId: S.tabId, frameId: S.rows[0]?.frameId ?? 0 }).then(() => toast('Undone')) }, 'Undo'),
      fillBtn));
    top.append(h('div', { class: 'row end small muted', style: 'margin-top:4px' }, 'Captcha, OTP, declarations and Submit stay with you.'));
    top.append(resultBox());
  }

  // ---- bottom: the customer's documents beside the form ----
  renderViewer(bottom);
}

function fillRow(r) {
  const f = r.field;
  const badge = r.locked
    ? h('span', { class: 'badge' }, f.sensitive === 'captcha' ? 'You type' : f.sensitive === 'otp' ? 'OTP: you' : f.sensitive === 'declaration' ? 'You tick' : f.sensitive === 'password' ? 'You type' : 'Read-only')
    : r.status === 'filled' ? h('span', { class: 'badge ok' }, '✓')
    : r.status === 'rejected' ? h('span', { class: 'badge bad', title: r.statusNote }, 'Refused')
    : r.status === 'no-option' ? h('span', { class: 'badge bad', title: r.statusNote }, 'No match')
    : r.status === 'skipped' ? h('span', { class: 'badge', title: r.statusNote }, 'Skipped')
    : r.status === 'missing' ? h('span', { class: 'badge bad' }, 'Gone')
    : r.how === 'template' ? h('span', { class: 'badge', title: 'Matched from your earlier fills of this form' }, 'Learned') : null;
  const cb = h('input', { type: 'checkbox', checked: r.include, disabled: r.locked, onchange: () => { r.include = cb.checked; } });
  const keySel = h('select', { class: 'key', disabled: r.locked, onchange: () => {
    r.key = keySel.value; r.note = '';
    if (isDetailKey(r.key)) { useDetail(r, findDetail(r.key, S.docs), 'manual'); renderFill(); return; }
    const v = r.key ? valueFor(f, r.key, S.customer?.profile || {}) : null;
    r.value = v ? v.value : ''; r.alts = v?.alts || []; r.how = 'manual';
    r.source = r.key ? S.customer?.sources?.[r.key] || null : null;
    if (f.type === 'file') r.fileDocId = photoDocFor(r.key)?.id || '';
    r.include = !!(r.value || r.fileDocId);
    renderFill();
  } }, keyOptions(f));
  // every detail of the documents can be picked too; listed when the menu is opened (long forms have hundreds of menus)
  const option = (doc, d) => h('option', { value: detailKey(doc, d) }, [d.section, d.label].filter(Boolean).join(' · '));
  const now = isDetailKey(r.key) ? findDetail(r.key, S.docs) : null;
  if (now) keySel.append(option(now.doc, now.d));
  keySel.value = r.key;
  const listDetails = () => {
    if (f.type === 'file' || keySel.querySelector('optgroup')) return;
    if (now) keySel.lastChild.remove();
    keySel.append(...S.docs.filter((d) => d.details?.length).map((doc) => h('optgroup', { label: DOC_LABEL[typeOf(doc)] || doc.name }, doc.details.map((d) => option(doc, d)))));
    keySel.value = r.key;
  };
  keySel.addEventListener('mousedown', listDetails);
  keySel.addEventListener('focus', listDetails);
  let valueCell;
  if (f.type === 'file') {
    const lim = limitsFromField(f);
    const thumb = h('img', { class: 'thumb', alt: '', hidden: true });
    const showThumb = async () => {
      const doc = S.docs.find((d) => d.id === r.fileDocId);
      thumb.hidden = !doc || kindOf(doc) !== 'image';
      if (!thumb.hidden) thumb.src = URL.createObjectURL(await fileFor(doc));
    };
    const sel = h('select', { onchange: () => { r.fileDocId = sel.value; r.include = !!sel.value; cb.checked = r.include; showThumb(); } }, h('option', { value: '' }, '— choose document —'),
      S.docs.filter(uploadable).map((d) => h('option', { value: d.id }, `${DOC_LABEL[d.doc_type] ? DOC_LABEL[d.doc_type] + ' · ' : ''}${d.name}`)));
    sel.value = r.fileDocId;
    showThumb().catch(() => {});
    const crop = h('button', { class: 'small', title: 'Crop the chosen picture', onclick: async () => {
      const doc = S.docs.find((d) => d.id === r.fileDocId);
      if (!doc) { toast('Choose a document first'); return; }
      const file = kindOf(doc) === 'pdf' ? await pdfFirstPage(await fileFor(doc)) : await fileFor(doc);
      const out = await cropImage(file, { aspect: lim.width ? lim.width / lim.height : r.key === 'photo' ? 3.5 / 4.5 : 0 });
      if (!out) return;
      const nd = await addToCustomer(out, `${doc.name.replace(/\.[^.]+$/, '')} (cropped).jpg`, r.key === 'photo' || r.key === 'signature' ? r.key : doc.doc_type, doc.id);
      if (nd) { r.fileDocId = nd.id; r.include = true; renderFill(); }
    } }, 'Crop');
    const rules = describeLimits(lim);
    valueCell = h('div', {}, h('div', { class: 'row' }, thumb, sel, crop),
      h('div', { class: 'muted small' }, r.sent ? `Sent: ${r.sent}` : rules ? `Form asks: ${rules}. It is fitted by itself.` : 'Sent as JPG, or as PDF if it is one.'));
  } else if ((f.type === 'select' || f.type === 'radio') && f.options?.length) {
    const sel = h('select', { disabled: r.locked, onchange: () => { r.value = sel.value; r.alts = []; r.include = !!sel.value; } },
      h('option', { value: '' }, '—'), f.options.filter((o) => o.text).map((o) => h('option', { value: o.text }, o.text)));
    // show the option the filler would pick
    const want = [r.value, ...r.alts].map((x) => String(x).toLowerCase());
    const hit = f.options.find((o) => want.includes(o.text.toLowerCase()) || want.includes(String(o.value).toLowerCase()))
      || f.options.find((o) => want.some((w) => w && o.text.toLowerCase().includes(w)));
    sel.value = hit ? hit.text : '';
    if (!hit && r.value) sel.append(h('option', { value: r.value, selected: true }, r.value + ' (will try)'));
    if (!hit && r.value) sel.value = r.value;
    valueCell = sel;
  } else if (f.type === 'checkbox') {
    const c2 = h('input', { type: 'checkbox', checked: /^(true|yes|1)$/i.test(String(r.value)), disabled: r.locked, onchange: () => { r.value = c2.checked; r.include = true; } });
    valueCell = c2;
  } else {
    const inp = h('input', { class: 'val', type: 'text', value: r.value, disabled: r.locked, oninput: () => { r.value = inp.value; r.include = !!inp.value; cb.checked = r.include; } });
    valueCell = inp;
  }
  const source = r.source ? h('div', { class: 'source', onclick: () => { S.viewerDocId = r.source.doc_id; renderFill(); } }, 'from ' + r.source.doc_name) : null;
  return h('tr', { class: r.locked ? 'locked' : r.low ? 'low' : '' },
    h('td', {}, cb),
    h('td', { class: 'lbl' }, h('div', {}, f.label || f.name || '(no label)'), h('div', {}, keySel)),
    h('td', {}, valueCell, source, r.note ? h('div', { class: 'muted small' }, r.note) : null),
    h('td', {}, badge));
}

async function doFill() {
  if (!S.customer) { toast('Choose a customer first'); return; }
  const byFrame = new Map();
  for (const r of S.rows) {
    if (!r.include || r.locked) continue;
    const item = { fid: r.field.fid, value: r.value, alts: r.alts, lowConfidence: r.low };
    if (r.field.type === 'file') {
      const doc = S.docs.find((d) => d.id === r.fileDocId);
      if (!doc) continue;
      const lim = limitsFromField(r.field);
      const fitted = await fitFile(await fileFor(doc), lim);
      const ext = { 'image/png': 'png', 'application/pdf': 'pdf' }[fitted.type] || 'jpg';
      r.sent = `${ext.toUpperCase()}, ${kbText(fitted)}` + (lim.maxKB && fitted.size > lim.maxKB * 1024 ? ` (could not get under ${lim.maxKB} KB: crop it smaller)` : '');
      item.file = { name: `${r.key || doc.doc_type || 'document'}.${ext}`, type: fitted.type, base64: await fileToBase64(fitted) };
    }
    if (!byFrame.has(r.frameId)) byFrame.set(r.frameId, []);
    byFrame.get(r.frameId).push(item);
  }
  if (!byFrame.size) { toast('Nothing ticked to fill'); return; }
  let filled = 0;
  for (const [frameId, items] of byFrame) {
    const res = await bg({ type: 'eaf:fill', tabId: S.tabId, frameId, items, opts: { speed: S.cfg.speed } });
    for (const x of res || []) {
      const r = rowFor(x.fid, frameId);
      if (r) { r.status = x.status; r.statusNote = x.note || x.picked || ''; if (x.status === 'filled') filled++; }
    }
  }
  await learnFromRows();
  await recordHistory(filled);
  const rejected = S.rows.filter((r) => r.status === 'rejected');
  if (rejected.length && S.cfg.trustedTyping === 'auto') await trustedRetry().catch((e) => toast(e.message));
  renderFill();
  toast(`Filled ${filled} field${filled === 1 ? '' : 's'}. Check them, then type the captcha or OTP and go on.`, 4000);
}

async function learnFromRows(rows = S.rows.filter((r) => r.status === 'filled' || r.how === 'manual')) {
  const byFp = new Map();
  for (const r of rows) {
    if (r.locked || r.how === 'detail') continue; // found by its label again next time
    const fp = r.scan.fingerprint;
    const tpl = byFp.get(fp) || { ...(await templateFor(r.scan)) };
    byFp.set(fp, learn(tpl, r.field, r.key));
  }
  for (const [fp, map] of byFp) {
    S.templates.set(fp, map);
    const scan = S.scans.find((s) => s.fingerprint === fp);
    await S.store.saveTemplate(fp, scan?.host || '', map).catch(() => {});
  }
}

async function recordHistory(filled) {
  if (!filled) return;
  const s0 = S.scans[0];
  try {
    if (!S.historyRow) {
      S.historyRow = await S.store.addHistory({
        customer_id: S.customer.id, customer_name: S.customer.profile?.full_name?.en || '', host: s0.host,
        form_title: s0.title, url_path: s0.path, status: 'filled', fields_filled: filled, steps: 1,
      });
    } else {
      S.historyRow.fields_filled = (S.historyRow.fields_filled || 0) + filled;
      S.historyRow.steps = (S.historyRow.steps || 1) + 1;
      await S.store.updateHistory(S.historyRow);
    }
  } catch (e) {
    toast(String(e.message || e), 5000);
  }
}

async function trustedRetry() {
  const has = await chrome.permissions.contains({ permissions: ['debugger'] });
  if (!has) {
    const ok = await chrome.permissions.request({ permissions: ['debugger'] });
    if (!ok) { toast('Real keystrokes need the debugger permission. Nothing was typed.'); return; }
  }
  const rejected = S.rows.filter((r) => r.status === 'rejected' && r.field.type !== 'file' && r.field.tag !== 'select');
  const byFrame = new Map();
  for (const r of rejected) {
    if (!byFrame.has(r.frameId)) byFrame.set(r.frameId, []);
    byFrame.get(r.frameId).push({ fid: r.field.fid, value: r.value });
  }
  toast('Typing with real keystrokes. Chrome shows a "debugging this browser" bar while it types.', 4000);
  for (const [frameId, items] of byFrame) {
    const res = await bg({ type: 'eaf:fill-trusted', tabId: S.tabId, frameId, items });
    for (const x of res || []) {
      const r = rowFor(x.fid, frameId);
      if (r) { r.status = x.status; r.statusNote = 'typed with real keys'; }
    }
  }
  renderFill();
}

async function aiMatch(quiet = false) {
  const unmatched = S.rows.filter((r) => !r.key && !r.locked && !r.missing);
  if (!unmatched.length) return;
  if (!quiet) toast('Asking AI about the unmatched field labels (no customer data is sent)…');
  // names of details only; family cards are left out, their sections are people's names
  const all = S.docs.filter((d) => !['jan_aadhaar', 'ration_card'].includes(d.doc_type)).flatMap((doc) => (doc.details || []).map((d) => ({ doc, d })));
  const matches = await matchUnknownFields(S.store, unmatched.map((r) => r.field), all.map(({ doc, d }, i) => ({ id: 'd' + i, doc: DOC_LABEL[typeOf(doc)] || 'Other', section: d.section, label: d.label })));
  const hits = [];
  for (const m of matches) {
    const r = unmatched.find((x) => x.field.fid === m.fid);
    const pick = /^d\d+$/.test(m.key) && all[+m.key.slice(1)];
    if (r && pick) { useDetail(r, pick, 'ai'); hits.push(r); continue; }
    if (!r || !m.key || !KEY_MAP[m.key]) continue;
    r.key = m.key; r.how = 'ai';
    const v = valueFor(r.field, r.key, S.customer?.profile || {});
    r.value = v ? v.value : ''; r.alts = v?.alts || [];
    r.include = !!r.value;
    hits.push(r);
  }
  const n = hits.length;
  await learnFromRows(hits); // remembered for this form, so a rescan keeps them
  renderFill();
  if (n || !quiet) toast(`AI matched ${n} more field${n === 1 ? '' : 's'}`);
}

function resultBox() {
  const box = h('div', { class: 'card', style: 'margin-top:10px' });
  const charge = h('input', { type: 'number', placeholder: 'Service charge ₹', value: S.historyRow?.service_charge ?? S.cfg.serviceChargeDefault ?? '' });
  const appNo = h('input', { type: 'text', placeholder: 'Application / receipt no.', value: S.historyRow?.application_no || '' });
  let last = Promise.resolve();
  const keep = (submitted) => (last = last.then(async () => {
    if (!S.customer) return;
    S.historyRow ||= await S.store.addHistory({ customer_id: S.customer.id, customer_name: S.customer.profile?.full_name?.en || '', host: S.scans[0]?.host || '', form_title: S.scans[0]?.title || '', status: 'filled', fields_filled: 0, steps: 1 });
    Object.assign(S.historyRow, { application_no: appNo.value.trim(), service_charge: charge.value ? Number(charge.value) : null });
    if (submitted || appNo.value.trim()) Object.assign(S.historyRow, { status: 'submitted', submitted_at: S.historyRow.submitted_at || new Date().toISOString() });
    await S.store.updateHistory(S.historyRow);
    toast('Saved to history');
  }).catch((e) => toast('Not saved: ' + e.message, 5000)));
  appNo.addEventListener('change', () => keep());
  charge.addEventListener('change', () => keep());
  box.append(h('div', { class: 'small muted' }, 'After you submit: the application number and your charge are saved to history by themselves.'),
    h('div', { class: 'row' }, h('button', { onclick: async () => {
      const found = (await bg({ type: 'eaf:read-result', tabId: S.tabId })).flatMap((r) => r.found);
      if (found.length) { appNo.value = found[0].number; keep(); } else toast('No application number found on this page. Type it in.');
    } }, 'Read number from page'), appNo, charge,
    h('button', { onclick: () => keep(true) }, 'Mark as submitted')));
  return box;
}

async function renderViewer(container) {
  container.replaceChildren();
  if (!S.customer || !S.docs.length) {
    container.append(h('p', { class: 'muted small' }, S.customer ? 'This customer has no documents yet. Add them in Customer; they show here beside the form.' : 'The customer\'s documents show here, beside the form.'));
    return;
  }
  if (!S.docs.find((d) => d.id === S.viewerDocId)) S.viewerDocId = S.docs[0].id;
  const tabs = h('div', { class: 'doc-tabs' },
    S.docs.map((d) => h('button', { class: d.id === S.viewerDocId ? 'active' : '', onclick: () => { S.viewerDocId = d.id; renderViewer(container); } }, DOC_LABEL[d.doc_type] || d.name)),
    h('button', { title: 'Open the documents in a separate window', onclick: () => openViewerWindow() }, 'Pop out ↗'));
  const body = h('div', { class: 'viewer' }, h('p', { class: 'muted small' }, 'Loading…'));
  container.append(tabs, body);
  const doc = S.docs.find((d) => d.id === S.viewerDocId);
  try {
    const file = await fileFor(doc);
    if (S.viewerCleanup) { try { S.viewerCleanup(); } catch (_) {} }
    S.viewerCleanup = await renderDocument(body, file, doc, { onCopy: (t) => navigator.clipboard.writeText(t).then(() => toast('Copied: ' + t)) });
  } catch (e) {
    body.replaceChildren(h('div', { class: 'notice bad' }, 'Could not open this document: ' + e.message));
  }
}

async function openViewerWindow() {
  const url = chrome.runtime.getURL(`sidepanel/viewer.html?customer=${encodeURIComponent(S.customer.id)}&doc=${encodeURIComponent(S.viewerDocId || '')}`);
  const w = await chrome.windows.getCurrent();
  const width = 560;
  await chrome.windows.create({ url, type: 'popup', width, height: Math.max(600, (w.height || 800)), left: Math.max(0, (w.left || 0) + (w.width || 1200) - width), top: w.top || 0 });
}

// ---------- history ----------
async function renderHistory() {
  const rows = await S.store.listHistory(300);
  const today = new Date().toDateString();
  const todays = rows.filter((r) => new Date(r.started_at).toDateString() === today);
  const earned = todays.reduce((s, r) => s + (Number(r.service_charge) || 0), 0);
  $view.append(h('div', { class: 'row' },
    h('div', { class: 'card grow' }, h('div', { class: 'muted small' }, 'Forms today'), h('div', { class: 'stat' }, todays.length)),
    h('div', { class: 'card grow' }, h('div', { class: 'muted small' }, 'Charges today'), h('div', { class: 'stat' }, '₹' + earned.toLocaleString('en-IN')))));
  const table = h('table', { class: 'fill' }, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Customer'), h('th', {}, 'Form'), h('th', {}, 'Application no.'), h('th', {}, '₹')));
  for (const r of rows) {
    table.append(h('tr', {},
      h('td', { class: 'small' }, fmtDate(r.started_at)),
      h('td', {}, r.customer_name || '—'),
      h('td', { class: 'small' }, (r.form_title || r.host || '').slice(0, 60), h('div', { class: 'muted small' }, `${r.fields_filled || 0} fields · ${r.status}`)),
      h('td', { class: 'small' }, r.application_no || ''),
      h('td', {}, r.service_charge ?? '')));
  }
  $view.append(rows.length ? table : h('p', { class: 'muted' }, 'Filled forms show here.'));
}

// ---------- settings ----------
function accountCard() {
  const { user, shop } = S.session;
  return h('section', { class: 'card' }, h('h3', {}, 'Account'),
    h('p', {}, shop.name, h('div', { class: 'muted small' }, user.email)),
    h('div', { class: 'row end' }, h('button', { onclick: () => signOut().catch((e) => toast(e.message)) }, 'Sign out')));
}

async function renderSettings() {
  const cfg = S.cfg;
  const speed = h('select', {}, h('option', { value: 'normal' }, 'Like a person (default)'), h('option', { value: 'fast' }, 'Fast typing'), h('option', { value: 'instant' }, 'Instant'));
  speed.value = cfg.speed;
  const trusted = h('select', {}, h('option', { value: 'ask' }, 'Offer when a page refuses a value'), h('option', { value: 'auto' }, 'Use by itself when a page refuses'), h('option', { value: 'off' }, 'Never'));
  trusted.value = cfg.trustedTyping;
  const keepA = h('input', { type: 'checkbox', checked: cfg.keepFullAadhaar });
  const autoScan = h('input', { type: 'checkbox', checked: cfg.autoScan });
  const docDays = h('input', { type: 'number', value: cfg.docRetentionDays, min: 1, max: 365 });
  const charge = h('input', { type: 'number', value: cfg.serviceChargeDefault, placeholder: 'e.g. 50' });

  const box = h('div', {}, h('p', { class: 'muted' }, 'Loading your plan…')); // filled when it arrives, wherever the user is by then
  $view.append(box, accountCard());
  planCard({ h, toast, store: S.store, shop: S.session.shop, email: S.session.user.email, refresh: async () => { await refreshAccount(); if (S.tab === 'settings') render(); } })
    .then((card) => box.replaceChildren(card), (e) => box.replaceChildren(h('div', { class: 'notice bad' }, 'Could not load your plan: ' + e.message)));

  $view.append(h('section', { class: 'card' }, h('h3', {}, 'Filling'),
    h('div', { class: 'field' }, h('label', {}, 'Typing speed'), speed),
    h('div', { class: 'field' }, h('label', {}, 'Real keystrokes (for pages that refuse normal filling; Chrome shows a debugging bar while typing)'), trusted),
    h('label', { class: 'row' }, autoScan, 'Rescan by itself when the page shows a new step'),
    h('div', { class: 'field' }, h('label', {}, 'Default service charge (₹)'), charge)));

  $view.append(h('section', { class: 'card' }, h('h3', {}, 'Privacy'),
    h('label', { class: 'row' }, keepA, 'Keep full Aadhaar numbers for repeat customers'),
    h('p', { class: 'muted small' }, 'Off: the full number is kept only until the browser closes, and only the last 4 digits are saved.'),
    h('div', { class: 'field' }, h('label', {}, 'Delete documents after (days)'), docDays)));

  const save = async () => {
    S.cfg = await setConfig({
      speed: speed.value,
      trustedTyping: trusted.value, keepFullAadhaar: keepA.checked, autoScan: autoScan.checked,
      docRetentionDays: Math.max(1, Number(docDays.value) || 30), serviceChargeDefault: charge.value,
    });
    toast('Saved');
  };
  for (const n of [speed, trusted, keepA, autoScan, docDays, charge]) n.addEventListener('change', () => save().catch((e) => toast('Not saved: ' + e.message, 5000)));
}

boot().catch((e) => { $view.replaceChildren(h('div', { class: 'notice bad' }, 'Could not start: ' + (e.message || e))); });
