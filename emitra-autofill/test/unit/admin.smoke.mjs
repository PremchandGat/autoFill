// The super admin portal against a pretend server.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const file = (p) => readFileSync(new URL('../../admin/' + p, import.meta.url), 'utf8');
const dom = new JSDOM(file('index.html').replace(/<script[\s\S]*?<\/script>/g, ''), { url: 'https://admin.example/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
const settings = { provider: 'claude', model: 'claude-opus-5-6', usd_per_million_input: 4, usd_per_million_output: 20, inr_per_usd: 92, free_docs: 10, inr_per_million_input: 800, inr_per_million_output: 4000, keys: {}, plans: [{ id: 'pro', name: 'Pro', price_inr: 499, credit_inr: 525 }] };
const shop = { id: 's1', name: '<img src=x onerror=alert(1)>', email: 'a@x.in', joined: '2026-12-20T00:00:00Z', balance: 0, free_docs_used: 10, documents: 10, spend: 40, charged: 0, received: 0, forms: 3, last_scan: null };
const overview = { totals: { spend: 40, free_spend: 40, charged: 0, received: 0, balances: 0, documents: 10, calls: 12, failed: 1, tokens_in: 1, tokens_out: 1 }, days: [{ day: '2026-12-21', spend: 40, charged: 0, documents: 10 }], models: [], shops: [shop], waiting: [], errors: [] };
let session = null, isAdmin = false, failOnce = true;
const calls = [];
const http = (status, body) => ({ data: null, error: { context: Response.json(body, { status }) } });
w.supabase = { createClient: (_u, _k, o) => { assert.equal(o.auth.storage, w.sessionStorage); return {
  auth: { getSession: async () => ({ data: { session } }), signOut: async () => { session = null; }, signInWithPassword: async ({ email, password }) => (password === 'pw' ? (session = { user: { email } }, {}) : { error: { code: 'invalid_credentials' } }) },
  functions: { invoke: async (name, { body }) => {
    assert.equal(name, 'emitra-admin'); calls.push(body);
    if (!isAdmin) return http(403, { error: 'This account is not a super admin.', code: 'notadmin' });
    if (body.action === 'add_balance') { if (failOnce) { failOnce = false; return http(500, { error: 'Try again' }); } shop.balance = body.credit; return { data: { balance: shop.balance } }; }
    if (body.action === 'save_settings') { settings.keys = { [body.settings.provider]: body.settings.key.slice(-4) }; Object.assign(settings, { ...body.settings, key: undefined }); return { data: settings }; }
    if (body.action === 'test_ai') return { data: { model: settings.model } };
    return { data: { overview, settings, shop: { orders: [], usage: [] } }[body.action] };
  } },
}; } };
w.confirm = () => true;
w.crypto.randomUUID ||= () => crypto.randomUUID();
w.eval(file('admin.js'));

const page = () => w.document.body.textContent;
const until = async (re) => { for (let i = 0; i < 60 && !re.test(page()); i++) await new Promise((r) => setTimeout(r, 20)); assert.match(page(), re); };
const button = (t) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === t);
const input = (t) => [...w.document.querySelectorAll('label')].find((l) => l.textContent.startsWith(t)).querySelector('input,select');
const submit = () => w.document.querySelector('main form').dispatchEvent(new w.SubmitEvent('submit', { cancelable: true, submitter: w.document.querySelector('main form button.primary') }));
let passed = 0;
const ok = (n) => { passed++; console.log('ok  ', n); };

await until(/Super admin sign in/);
input('Email').value = 'me@x.in'; input('Password').value = 'pw'; submit();
await until(/not a super admin/);
assert.equal(session, null);
assert.equal(w.document.querySelector('nav').hidden, true);
isAdmin = true;
input('Email').value = 'me@x.in'; input('Password').value = 'pw'; submit();
await until(/AI cost to you/);
assert.match(page(), /₹40\.00/);
ok('only a super admin gets in, and sees what the AI cost');

button('Shops').click();
assert.equal(w.document.querySelectorAll('main img').length, 0); // a shop's name is only ever text
button('Renew').click();
assert.deepEqual([input('Money').value, input('Balance to add').value], ['499', '525']);
submit(); await until(/Try again/);
await new Promise((r) => setTimeout(r, 30));
submit(); await until(/now has ₹525/);
const [first, second] = calls.filter((c) => c.action === 'add_balance');
assert.equal(first.order_id, second.order_id); // tried again: the server sees the same payment
assert.deepEqual([second.shop_id, second.plan_id, second.paid, second.credit], ['s1', 'pro', 499, 525]);
ok('a plan is renewed by hand, and a second try can\'t add it twice');

button('AI and prices').click();
assert.match(page(), /No API key is saved/);
input('Provider').value = 'openai'; input('Provider').dispatchEvent(new w.Event('change'));
assert.deepEqual([input('Model').value, input('Tokens read, $').value], ['gpt-6.2-sol', '']); // its price must be typed, not guessed
input('Provider').value = 'claude'; input('Provider').dispatchEvent(new w.Event('change'));
assert.equal(input('Tokens written, $').value, '20');
input('API key').value = 'sk-abc-9876';
button('Save and test the AI').click();
await until(/claude-opus-5-6 works/);
assert.equal(input('API key').value, '');
assert.match(input('API key').placeholder, /ends in 9876/);
ok('the AI key and prices are saved and tested, and the key is not shown again');

console.log(`\n${passed} passed`);
process.exit(0);
