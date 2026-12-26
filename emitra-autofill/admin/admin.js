// Super admin portal. Shows nothing by itself: every number and every change
// goes through the emitra-admin server function, which checks the account.
'use strict';
const URL_ = 'https://iyttgillvcfhurjjjeps.supabase.co';
const KEY = 'sb_publishable_MFqDfaCmw0ci53WfnVKjuw_chHPJc--'; // the public key
// Signed in only until this browser tab is closed.
const sb = window.supabase.createClient(URL_, KEY, { auth: { storage: window.sessionStorage, detectSessionInUrl: false } });

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return n;
}
const $ = (id) => document.getElementById(id);
const view = $('view');
const inr = (n, d = 2) => (n < 0 ? '−₹' : '₹') + Math.abs(Number(n || 0)).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const num = (n) => Number(n || 0).toLocaleString('en-IN');
const when = (t, time = true) => (t ? new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) }) : '–');
function toast(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { $('toast').hidden = true; }, 5000); }
const field = (label, input) => h('label', {}, h('span', {}, label), input);
// Runs a button's work once at a time and shows what went wrong.
const busy = (fn) => async (e) => {
  e.preventDefault();
  const b = e.submitter || e.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  try { await fn(); } catch (err) { toast(err.message); }
  b.disabled = false;
};
const table = (heads, rows, empty = 'Nothing yet.') => (rows.length
  ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((t) => h('th', { class: t[0] === '#' ? 'n' : null, scope: 'col' }, t.replace(/^#/, ''))))),
    h('tbody', {}, rows.map((r) => (r instanceof Node ? r : h('tr', {}, r.map((c, i) => h('td', { class: heads[i][0] === '#' ? 'n' : null }, c))))))))
  : h('p', { class: 'muted' }, empty));

async function api(action, body = {}) {
  const { data, error } = await sb.functions.invoke('emitra-admin', { body: { action, ...body } });
  if (!error) return data;
  let j = {};
  try { j = await error.context.json(); } catch (_) { /* no answer from the server */ }
  if (j.code === 'signin' || j.code === 'notadmin') { await sb.auth.signOut({ scope: 'local' }); signInPage(j.error); }
  throw new Error(j.error || 'Could not reach the server. Check the internet connection.');
}

// ---------- sign in ----------
function signInPage(note = '') {
  document.querySelector('nav').hidden = true;
  $('who').replaceChildren();
  const email = h('input', { type: 'email', required: true, autocomplete: 'username' });
  const password = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  view.replaceChildren(h('form', { class: 'card narrow', onsubmit: busy(async () => {
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
    if (error) throw new Error({ invalid_credentials: 'Wrong email or password.', email_not_confirmed: 'Verify this email first.' }[error.code] || error.message);
    await start();
  }) }, h('h2', {}, 'Super admin sign in'), note ? h('p', { class: 'notice' }, note) : null,
    h('div', { class: 'fields' }, field('Email', email)), h('div', { class: 'fields' }, field('Password', password)),
    h('button', { class: 'primary' }, 'Sign in')));
}

// ---------- period ----------
const P = { tab: 'overview', period: 'month', data: null, q: '', open: null };
const PERIODS = { month: 'This month', last: 'Last month', d30: 'Last 30 days', all: 'All time' };
function range() {
  const t = new Date(), y = t.getFullYear(), m = t.getMonth(), tomorrow = new Date(y, m, t.getDate() + 1);
  return { month: [new Date(y, m, 1), tomorrow], last: [new Date(y, m - 1, 1), new Date(y, m, 1)], d30: [new Date(y, m, t.getDate() - 29), tomorrow], all: [new Date(2026, 0, 1), tomorrow] }[P.period];
}
const periodPicker = () => {
  const s = h('select', { onchange: () => { P.period = s.value; load().catch((e) => toast(e.message)); } }, Object.entries(PERIODS).map(([id, t]) => h('option', { value: id }, t)));
  s.value = P.period;
  return field('Period', s);
};
async function load() {
  const [from, to] = range();
  P.data = await api('overview', { from: from.toISOString(), to: to.toISOString() });
  draw();
}

// ---------- overview ----------
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// One bar per day, or per month for "All time".
function bars(days) {
  const by = new Map();
  if (P.period === 'all') for (const d of days) { const k = d.day.slice(0, 7), o = by.get(k) || { spend: 0, documents: 0 }; by.set(k, { spend: o.spend + d.spend, documents: o.documents + d.documents }); }
  else {
    const [from, to] = range(), found = new Map(days.map((d) => [d.day, d]));
    for (let d = new Date(from); d < to; d.setDate(d.getDate() + 1)) by.set(dayKey(d), found.get(dayKey(d)) || { spend: 0, documents: 0 });
  }
  const name = (k) => (k.length === 7 ? new Date(k + '-01T00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : new Date(k + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
  return [...by].map(([k, d]) => ({ name: name(k), ...d }));
}
function costChart(list) {
  const max = Math.max(...list.map((d) => d.spend), 0);
  if (!max) return h('p', { class: 'muted' }, 'No AI use in this period.');
  const show = (e, d) => {
    const t = $('tip'), r = e.currentTarget.getBoundingClientRect();
    t.textContent = `${d.name}\n${inr(d.spend)} AI cost\n${num(d.documents)} documents`;
    t.hidden = false;
    t.style.left = Math.min(innerWidth - t.offsetWidth - 8, Math.max(8, r.left + r.width / 2 - t.offsetWidth / 2)) + 'px';
    t.style.top = r.top + 8 + 'px';
  };
  const hide = () => { $('tip').hidden = true; };
  return h('div', {}, h('div', { class: 'muted small' }, inr(max)), h('div', { class: 'plot' },
    list.map((d) => h('div', { class: 'bar', tabindex: 0, role: 'img', 'aria-label': `${d.name}: ${inr(d.spend)}, ${d.documents} documents`, onmouseenter: (e) => show(e, d), onfocus: (e) => show(e, d), onmouseleave: hide, onblur: hide },
      h('i', { style: `height:${d.spend ? Math.max(1, (d.spend / max) * 100) : 0}%` })))),
  list.length > 1 ? h('div', { class: 'axis muted small' }, h('span', {}, list[0].name), h('span', {}, list.at(-1).name)) : h('p', { class: 'muted small' }, list[0].name));
}
function overview() {
  const { totals: t, days, models, errors } = P.data;
  const tile = (label, value, sub) => h('div', { class: 'card tile' }, h('span', { class: 'muted' }, label), h('b', {}, value), h('span', { class: 'muted small' }, sub));
  const list = bars(days);
  view.replaceChildren(h('div', { class: 'row' }, periodPicker()),
    h('div', { class: 'tiles' },
      tile('AI cost to you', inr(t.spend), `${inr(t.free_spend)} of it on free scans`),
      tile('Money received', inr(t.received), `Shops still hold ${inr(t.balances)} unused balance`),
      tile('Balance used by shops', inr(t.charged), 'What paid scans took off their balance'),
      tile('Documents scanned', num(t.documents), `${num(t.calls)} AI calls, ${num(t.failed)} failed`)),
    h('section', { class: 'card' }, h('h2', {}, 'AI cost to you, ', P.period === 'all' ? 'by month' : 'by day'), costChart(list),
      h('details', {}, h('summary', { class: 'small' }, 'Show as a table'), table([P.period === 'all' ? 'Month' : 'Day', '#AI cost', '#Documents'], list.filter((d) => d.spend || d.documents).map((d) => [d.name, inr(d.spend), num(d.documents)])))),
    h('section', { class: 'card' }, h('h2', {}, 'By AI model'),
      table(['Model', '#Calls', '#Tokens read', '#Tokens written', '#AI cost'], models.map((m) => [m.model, num(m.calls), num(m.tokens_in), num(m.tokens_out), inr(m.spend)])),
      h('p', { class: 'muted small' }, 'Worked out from the tokens used and the prices saved under AI and prices at that time. The bill from your AI provider is the final figure.')),
    errors.length ? h('section', { class: 'card' }, h('h2', {}, 'Latest AI problems'), table(['When', 'Shop', 'Model', 'Problem'], errors.map((e) => [when(e.at), e.shop, e.model || '–', e.error]))) : '');
}

// ---------- shops ----------
const TASK = { read: 'Document', group: 'Sorting documents', match: 'Form fields' };
function shops() {
  const box = h('div');
  const search = h('input', { type: 'search', value: P.q, placeholder: 'Shop name or email', oninput: () => { P.q = search.value; rows(); } });
  function rows() {
    const q = P.q.trim().toLowerCase();
    const found = P.data.shops.filter((s) => !q || `${s.name} ${s.email}`.toLowerCase().includes(q));
    box.replaceChildren(table(['Shop', '#Balance', '#Free used', '#Documents', '#Forms filled', '#AI cost', '#Balance used', '#Paid', 'Last scan', ''], found.flatMap((s) => {
      const open = P.open === s.id;
      const line = h('tr', { class: open ? 'open' : null }, h('td', {}, s.name, h('div', { class: 'muted small' }, s.email), h('div', { class: 'muted small' }, 'Joined ' + when(s.joined, false))),
        [inr(s.balance), num(s.free_docs_used), num(s.documents), num(s.forms), inr(s.spend), inr(s.charged), inr(s.received)].map((v) => h('td', { class: 'n' }, v)), h('td', {}, when(s.last_scan)),
        h('td', {}, h('button', { class: open ? null : 'primary', 'aria-expanded': String(open), onclick: () => { P.open = open ? null : s.id; rows(); } }, open ? 'Close' : 'Renew')));
      return open ? [line, h('tr', {}, h('td', { colspan: 10 }, manage(s)))] : [line];
    }), q ? 'No shop matches.' : 'No shops yet. They appear here after their first sign-in.'));
  }
  rows();
  const { waiting } = P.data;
  view.replaceChildren(h('div', { class: 'row' }, periodPicker(), h('div', { class: 'grow' }, field('Find a shop', search))),
    h('section', { class: 'card' }, h('h2', {}, `Shops (${num(P.data.shops.length)})`), h('p', { class: 'muted small' }, 'Documents, forms, costs and payments are for the period above. Balance and free documents are as of now.'), box),
    waiting.length ? h('section', { class: 'card' }, h('h2', {}, `Signed up, not started yet (${num(waiting.length)})`), h('p', { class: 'muted small' }, 'They have not verified their email, or have not signed in after it.'),
      table(['Shop', 'Email', 'Signed up'], waiting.map((x) => [x.name || '–', x.email, when(x.joined)]))) : '');
}
function manage(s) {
  let order = crypto.randomUUID(); // one id per form: pressing twice adds the balance once
  const plan = h('select', { onchange: () => pick() }, P.settings.plans.map((p) => h('option', { value: p.id }, `${p.name}: pays ${inr(p.price_inr, 0)}, gets ${inr(p.credit_inr, 0)}`)), h('option', { value: '' }, 'Other amount'));
  const paid = h('input', { type: 'number', step: '0.01', required: true });
  const credit = h('input', { type: 'number', step: '0.01', required: true });
  const note = h('input', { type: 'text', maxlength: 300, placeholder: 'e.g. UPI 4512, cash' });
  const pick = () => { const p = P.settings.plans.find((x) => x.id === plan.value); if (p) { paid.value = p.price_inr; credit.value = p.credit_inr; } };
  pick();
  const past = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  api('shop', { shop_id: s.id }).then((d) => past.replaceChildren(
    h('h3', {}, 'Payments and balance added'), table(['When', 'Plan', '#Paid', '#Balance added', 'How', 'Note'], d.orders.map((o) => [when(o.paid_at), o.plan || 'Other', inr(o.price_inr), inr(o.credit_inr), o.source === 'manual' ? 'Added by ' + (o.added_by || 'admin') : 'Razorpay', o.note || ''])),
    h('h3', {}, 'Latest AI use'), table(['When', 'What', 'Result', 'Model', '#Tokens', '#AI cost', '#Shop paid'], d.usage.map((u) => [when(u.created_at), TASK[u.task], { done: 'Done', failed: 'Failed', running: 'Running' }[u.status] + (u.error ? ': ' + u.error : ''), u.model || '–', num(u.input_tokens + u.output_tokens), inr(u.spend_inr), u.is_free ? 'Free' : inr(u.cost_inr)]))),
  (e) => past.replaceChildren(h('p', { class: 'notice' }, e.message)));
  return h('div', {}, h('form', { onsubmit: busy(async () => {
    const c = Number(credit.value);
    if (!confirm(c < 0 ? `Take ${inr(-c)} off the balance of ${s.name}?` : `Add ${inr(c)} to the balance of ${s.name}?`)) return;
    const r = await api('add_balance', { order_id: order, shop_id: s.id, plan_id: plan.value, paid: Number(paid.value), credit: c, note: note.value });
    order = crypto.randomUUID();
    toast(`${s.name} now has ${inr(r.balance)}`);
    await load();
  }) }, h('div', { class: 'fields' }, field('Plan', plan), field('Money you received (₹)', paid), field('Balance to add (₹)', credit), field('Note, only you see it', note)),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Add balance'), h('span', { class: 'muted small' }, 'To correct a mistake, choose Other amount and type the balance with a minus.'))), past);
}

// ---------- AI and prices ----------
// Prices are dollars per million tokens (read, written). Only Claude's are filled in; copy the others from the provider's page.
const PROVIDERS = {
  claude: { label: 'Claude (Anthropic)', key: 'platform.claude.com, API keys', models: { 'claude-opus-5-6': [4, 20], 'claude-sonnet-5-6': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] } },
  openai: { label: 'OpenAI (ChatGPT)', key: 'platform.openai.com/api-keys', models: { 'gpt-6.2-sol': null } },
  gemini: { label: 'Google Gemini', key: 'aistudio.google.com/apikey', models: { 'gemini-3.8-flash': null } },
  deepseek: { label: 'DeepSeek', key: 'platform.deepseek.com/api_keys', models: { 'deepseek-flash': null } },
};
function aiPage() {
  const c = P.settings;
  const n = (key, step = 'any') => h('input', { type: 'number', min: 0, step, required: true, value: c[key], oninput: () => example() });
  const provider = h('select', { onchange: () => { model.value = Object.keys(PROVIDERS[provider.value].models)[0]; names(); price(); } }, Object.entries(PROVIDERS).map(([id, p]) => h('option', { value: id }, p.label)));
  provider.value = c.provider;
  const list = h('datalist', { id: 'models' });
  const model = h('input', { type: 'text', list: 'models', required: true, maxlength: 100, value: c.model, onchange: () => price() });
  const key = h('input', { type: 'password', autocomplete: 'new-password' });
  const help = h('p', { class: 'muted small' });
  const inUsd = n('usd_per_million_input'), outUsd = n('usd_per_million_output'), rate = n('inr_per_usd'), inInr = n('inr_per_million_input'), outInr = n('inr_per_million_output'), free = n('free_docs', 1);
  const names = () => {
    const p = PROVIDERS[provider.value], last = c.keys[provider.value];
    list.replaceChildren(...Object.keys(p.models).map((m) => h('option', { value: m })));
    key.placeholder = last ? `Saved, ends in ${last}. Leave empty to keep it.` : 'Paste the API key';
    help.textContent = `Get a key at ${p.key}. It is kept encrypted on the server and is never shown again.`;
  };
  const price = () => {
    const known = PROVIDERS[provider.value].models[model.value.trim()];
    const same = provider.value === c.provider && model.value.trim() === c.model;
    [inUsd.value, outUsd.value] = known || (same ? [c.usd_per_million_input, c.usd_per_million_output] : ['', '']);
    example();
  };
  const sample = h('p', { class: 'muted' });
  const example = () => {
    const cost = (5000 * inUsd.value + 1000 * outUsd.value) / 1e6 * rate.value, pay = (5000 * inInr.value + 1000 * outInr.value) / 1e6;
    sample.textContent = inUsd.value === '' || outUsd.value === '' ? 'Type what the provider charges for this model, from its price page.'
      : `Example: a document that uses 5,000 tokens read and 1,000 written costs you ${inr(cost)}, and the shop pays ${inr(pay)}.`;
  };
  const save = async () => {
    if (!form.reportValidity()) return false;
    P.settings = await api('save_settings', { settings: { provider: provider.value, model: model.value, key: key.value, usd_per_million_input: inUsd.value, usd_per_million_output: outUsd.value, inr_per_usd: rate.value,
      free_docs: free.value, inr_per_million_input: inInr.value, inr_per_million_output: outInr.value } });
    return true;
  };
  const form = h('form', { class: 'card', onsubmit: busy(async () => { if (await save()) { aiPage(); toast('Saved. New scans use this now.'); } }) },
    h('h2', {}, 'AI that reads the documents'),
    h('div', { class: 'fields' }, field('Provider', provider), field('Model', model), field('API key', key)), list, help,
    h('h3', {}, 'What the provider charges you'),
    h('div', { class: 'fields' }, field('Tokens read, $ per million', inUsd), field('Tokens written, $ per million', outUsd), field('Rupees for one dollar', rate)),
    h('h3', {}, 'What shops pay from their balance'),
    h('div', { class: 'fields' }, field('Tokens read, ₹ per million', inInr), field('Tokens written, ₹ per million', outInr), field('Free documents for a new shop', free)),
    sample,
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Save'), h('button', { type: 'button', onclick: busy(async () => {
      if (!await save()) return;
      const r = await api('test_ai').finally(aiPage);
      toast(`${r.model} works.`);
    }) }, 'Save and test the AI')));
  names(); example();
  view.replaceChildren(c.keys[c.provider] ? '' : h('p', { class: 'notice' }, 'No API key is saved for this provider, so shops can not scan documents yet.'), form);
}

// ---------- start ----------
function draw() {
  $('tip').hidden = true;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === P.tab));
  ({ overview, shops, ai: aiPage })[P.tab]();
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => { P.tab = b.dataset.tab; draw(); }));
async function start() {
  const { data } = await sb.auth.getSession();
  if (!data.session) { signInPage(); return; }
  view.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  P.settings = await api('settings');
  document.querySelector('nav').hidden = false;
  $('who').replaceChildren(data.session.user.email + ' ', h('button', { class: 'link', onclick: async () => { await sb.auth.signOut({ scope: 'local' }); P.data = null; signInPage(); } }, 'Sign out'));
  await load();
}
start().catch((e) => { if (!view.querySelector('form')) view.replaceChildren(h('p', { class: 'notice' }, e.message), h('button', { onclick: () => location.reload() }, 'Try again')); });
