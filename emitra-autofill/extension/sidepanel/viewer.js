// Pop-out window that shows one customer's documents, for a wide screen where
// the form and the documents can sit side by side at full size.
import { getStore } from '../lib/store.js';
import { renderDocument } from '../lib/docs.js';
import { DOC_TYPES } from '../lib/profile-keys.js';

const LABEL = Object.fromEntries(DOC_TYPES.map((d) => [d.id, d.label]));
const params = new URLSearchParams(location.search);
const store = getStore();
const customer = await store.getCustomer(params.get('customer'));
const docs = await store.listDocuments(customer.id);
let current = params.get('doc') || docs[0]?.id;
let cleanup = null;
document.getElementById('title').textContent = customer.profile?.full_name?.en || 'Documents';
document.title = (customer.profile?.full_name?.en || 'Customer') + ' · documents';

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2200);
}

async function show() {
  const tabs = document.getElementById('tabs');
  tabs.replaceChildren(...docs.map((d) => {
    const b = document.createElement('button');
    b.textContent = LABEL[d.doc_type] || d.name;
    b.className = d.id === current ? 'active' : '';
    b.onclick = () => { current = d.id; show(); };
    return b;
  }));
  const body = document.getElementById('body');
  const doc = docs.find((d) => d.id === current);
  if (!doc) { body.textContent = 'No documents.'; return; }
  if (cleanup) { try { cleanup(); } catch (_) {} }
  const f = await store.getBlob(doc);
  const file = f instanceof File ? f : new File([f], doc.name, { type: doc.mime || f.type });
  cleanup = await renderDocument(body, file, doc, { onCopy: (t) => navigator.clipboard.writeText(t).then(() => toast('Copied: ' + t)) });
}
show();
