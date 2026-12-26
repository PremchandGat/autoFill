// Data layer on Supabase: Auth, Postgres tables with row level security per
// shop, and a private Storage bucket for documents.
//
// The full Aadhaar number is never written there unless the shop
// turns on "keep full Aadhaar" in Settings. Otherwise it lives only in
// chrome.storage.session (cleared when the browser closes) and the stored
// profile keeps the last 4 digits.

import { maskAadhaar } from './mask.js';
import { getConfig, SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { invoke } from './ai.js';

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));
const now = () => new Date().toISOString();
const addDays = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

// ---------- Aadhaar stash ----------
async function stashAadhaar(customerId, value) {
  const key = 'aadhaar:' + customerId;
  if (value) await chrome.storage.session.set({ [key]: value });
}
async function stashedAadhaar(customerId) {
  const key = 'aadhaar:' + customerId;
  const r = await chrome.storage.session.get(key);
  return r[key] || '';
}
export function last4(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : '';
}
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function splitSecrets(customer, cfg) {
  const c = structuredClone(customer);
  const full = String(c.profile?.aadhaar || '').replace(/\D/g, '');
  if (full.length === 12) {
    c.aadhaar_last4 = full.slice(-4);
    c.aadhaar_hash = await sha256('eaf:' + full);
    if (!cfg.keepFullAadhaar) {
      await stashAadhaar(c.id, full);
      c.profile.aadhaar = '';
    }
  }
  return c;
}
async function joinSecrets(customer) {
  if (!customer) return customer;
  if (!customer.profile?.aadhaar) {
    const s = await stashedAadhaar(customer.id);
    if (s) customer.profile = { ...customer.profile, aadhaar: s };
  }
  return customer;
}

// What a document keeps of the text and details read from it: like the profile,
// only the last 4 Aadhaar digits, unless the shop keeps full numbers.
async function storedDoc(doc) {
  return (await getConfig()).keepFullAadhaar ? doc : maskAadhaar(doc);
}

// ---------- Supabase ----------
const chromeStorage = {
  getItem: async (k) => (await chrome.storage.local.get(k))[k] ?? null,
  setItem: async (k, v) => chrome.storage.local.set({ [k]: v }),
  removeItem: async (k) => chrome.storage.local.remove(k),
};

let client;
const supabaseClient = () => (client ||= window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { storage: chromeStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
}));

function must({ data, error }) {
  if (error) throw new Error(error.message || String(error));
  return data;
}

function cloud(sb) {
  let shopCache = null;
  // The shop with its balance and free scans. fresh: ask again, e.g. after a scan.
  const shop = async (fresh = false) => {
    if (shopCache && !fresh) return shopCache;
    const { data: s } = await sb.auth.getSession();
    if (!s.session) throw new Error('Sign in first');
    const read = () => sb.from('emitra_shop_members').select('role, shops:emitra_shops(*)').order('created_at').limit(1);
    let res = await read();
    if (/PGRST205|42P01/.test(res.error?.code)) throw new Error('The e-Mitra server is not set up yet (its tables are missing).');
    if (!must(res).length) { must(await sb.rpc('emitra_create_my_shop')); res = await read(); }
    const [row] = must(res);
    const freeDocs = must(await sb.from('emitra_settings').select('free_docs').single()).free_docs;
    shopCache = { ...row.shops, role: row.role, balance: Number(row.shops.balance_inr), freeDocs, freeLeft: Math.max(0, freeDocs - row.shops.free_docs_used) };
    return shopCache;
  };
  const toCustomer = (r) => r && ({
    id: r.id, family_id: r.family_id, profile: r.profile || {}, sources: r.sources || {}, consent_at: r.consent_at,
    full_name_en: r.full_name_en, full_name_hi: r.full_name_hi, mobile: r.mobile, aadhaar_last4: r.aadhaar_last4, aadhaar_hash: r.aadhaar_hash,
    created_at: r.created_at, updated_at: r.updated_at,
  });
  const toDoc = (r) => r && ({
    id: r.id, customer_id: r.customer_id, name: r.file_name, mime: r.mime_type, size: r.size_bytes, doc_type: r.doc_type,
    status: r.status, text: r.extracted_text || '', fields: r.extracted || [], storage_path: r.storage_path,
    boxes: r.meta?.boxes || null, derived_from: r.meta?.derived_from || '', details: r.meta?.details || [], answer_id: r.meta?.answer_id || '',
    created_at: r.created_at, delete_after: r.delete_after,
  });
  return {
    client: sb,
    async session() {
      const { data } = await sb.auth.getSession();
      if (!data.session) return null;
      return { user: data.session.user, shop: await shop() };
    },
    account: () => shop(true),
    async plans() { return must(await sb.from('emitra_plans').select('id, name, price_inr, credit_inr').eq('active', true).order('price_inr')); },
    async usage() { return must(await sb.from('emitra_ai_usage').select('task, is_free, cost_inr, input_tokens, output_tokens, created_at').eq('status', 'done').order('created_at', { ascending: false }).limit(20)); },
    buyPlan: (id) => invoke(sb, 'emitra-billing', { action: 'buy', plan_id: id }),
    checkPayments: () => invoke(sb, 'emitra-billing', { action: 'check' }),
    async hasOpenOrder() { return must(await sb.from('emitra_orders').select('id').eq('status', 'created').gt('created_at', new Date(Date.now() - 7 * 864e5).toISOString()).limit(1)).length > 0; },
    async listCustomers(q = '') {
      let req = sb.from('emitra_customers').select('*').order('updated_at', { ascending: false }).limit(1000);
      const n = q.trim();
      if (n) {
        const safe = n.replace(/[%,()]/g, ' ');
        req = req.or(`full_name_en.ilike.%${safe}%,full_name_hi.ilike.%${safe}%,mobile.ilike.%${safe}%,aadhaar_last4.eq.${safe.slice(-4)}`);
      }
      return must(await req).map(toCustomer);
    },
    async getCustomer(id) { return joinSecrets(toCustomer(must(await sb.from('emitra_customers').select('*').eq('id', id).single()))); },
    async saveCustomer(c, cfg) {
      const s = await shop();
      const row = await splitSecrets({ ...c, id: c.id || uid() }, cfg);
      const payload = {
        id: row.id, shop_id: s.id, family_id: row.family_id || null,
        full_name_en: row.profile?.full_name?.en || null, full_name_hi: row.profile?.full_name?.hi || null,
        mobile: row.profile?.mobile || null, aadhaar_last4: row.aadhaar_last4 || null, aadhaar_hash: row.aadhaar_hash || null,
        profile: row.profile || {}, sources: row.sources || {}, consent_at: row.consent_at || null,
        delete_after: addDays(cfg.customerRetentionDays || 365), updated_at: now(),
      };
      return joinSecrets(toCustomer(must(await sb.from('emitra_customers').upsert(payload).select().single())));
    },
    async deleteCustomer(id) {
      const docs = await this.listDocuments(id);
      if (docs.length) must(await sb.storage.from('emitra-docs').remove(docs.map((d) => d.storage_path)));
      must(await sb.from('emitra_customers').delete().eq('id', id));
    },
    async listDocuments(customerId) {
      return must(await sb.from('emitra_documents').select('*').eq('customer_id', customerId).order('created_at')).map(toDoc);
    },
    async addDocument(customerId, file, meta, cfg) {
      const s = await shop();
      const id = uid();
      const path = `${s.id}/${customerId}/${id}`;
      must(await sb.storage.from('emitra-docs').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false }));
      const row = {
        id, shop_id: s.id, customer_id: customerId, file_name: file.name || 'document', mime_type: file.type || '',
        size_bytes: file.size, doc_type: meta.doc_type || null, storage_path: path, status: 'uploaded',
        extracted_text: meta.text || null, delete_after: addDays(cfg.docRetentionDays || s.doc_retention_days || 30),
      };
      return toDoc(must(await sb.from('emitra_documents').insert(row).select().single()));
    },
    async updateDocument(doc) {
      const d = await storedDoc(doc);
      must(await sb.from('emitra_documents').update({
        doc_type: d.doc_type || null, status: d.status, extracted_text: d.text || null, extracted: d.fields || [],
        meta: { boxes: d.boxes || null, derived_from: d.derived_from || '', details: d.details || [], ...(d.answer_id && { answer_id: d.answer_id }) },
      }).eq('id', d.id));
      return doc;
    },
    async getBlob(doc) {
      const data = must(await sb.storage.from('emitra-docs').download(doc.storage_path));
      sb.from('emitra_audit_log').insert({ shop_id: (await shop()).id, action: 'document.view', target_id: doc.id }).then(() => {});
      return new File([data], doc.name, { type: doc.mime || data.type });
    },
    async deleteDocument(doc) {
      must(await sb.storage.from('emitra-docs').remove([doc.storage_path]));
      must(await sb.from('emitra_documents').delete().eq('id', doc.id));
    },
    async getTemplate(fp) {
      const s = await shop();
      const rows = must(await sb.from('emitra_form_templates').select('shop_id, field_map').eq('form_fingerprint', fp));
      const own = rows.find((r) => r.shop_id === s.id);
      const shared = rows.find((r) => !r.shop_id);
      return { ...(shared?.field_map || {}), ...(own?.field_map || {}) };
    },
    async saveTemplate(fp, host, map) {
      const s = await shop();
      must(await sb.from('emitra_form_templates').upsert({ shop_id: s.id, form_fingerprint: fp, host, field_map: map, updated_at: now() }, { onConflict: 'shop_id,form_fingerprint' }));
    },
    async addHistory(h) {
      const s = await shop();
      const { data: u } = await sb.auth.getUser();
      const row = {
        shop_id: s.id, user_id: u.user.id, customer_id: h.customer_id || null, host: h.host, form_title: h.form_title,
        url_path: h.url_path || null, status: h.status || 'filled', fields_filled: h.fields_filled || 0, steps: h.steps || 1,
      };
      const r = must(await sb.from('emitra_fill_sessions').insert(row).select().single());
      return { ...h, id: r.id, started_at: r.started_at };
    },
    async updateHistory(h) {
      must(await sb.from('emitra_fill_sessions').update({
        status: h.status, application_no: h.application_no || null, service_charge_inr: h.service_charge || null,
        fields_filled: h.fields_filled, steps: h.steps, submitted_at: h.submitted_at || null,
      }).eq('id', h.id));
      return h;
    },
    async listHistory(limit = 200) {
      const rows = must(await sb.from('emitra_fill_sessions').select('*, customers:emitra_customers(full_name_en)').order('started_at', { ascending: false }).limit(limit));
      return rows.map((r) => ({
        id: r.id, customer_id: r.customer_id, customer_name: r.customers?.full_name_en || '', host: r.host, form_title: r.form_title,
        status: r.status, application_no: r.application_no, service_charge: r.service_charge_inr, fields_filled: r.fields_filled,
        steps: r.steps, started_at: r.started_at, submitted_at: r.submitted_at,
      }));
    },
    // Also done daily on the server if the retention-cleanup function is deployed.
    async runRetention() {
      const today = new Date().toISOString().slice(0, 10);
      const docs = must(await sb.from('emitra_documents').select('id, storage_path').lt('delete_after', today).limit(500));
      for (const d of docs) await this.deleteDocument(d);
      const old = must(await sb.from('emitra_customers').select('id').lt('delete_after', today).limit(100));
      for (const c of old) await this.deleteCustomer(c.id);
      return docs.length + old.length;
    },
  };
}

export const getStore = () => cloud(supabaseClient());
