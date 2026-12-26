// Runs the setup SQL on an in-process Postgres (PGlite) that already holds
// another app's clashing tables, then checks access, free scans and charging.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const file = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const db = await PGlite.create({ extensions: { pgcrypto } });
await db.exec(file('../sql/supabase-stub.sql'));
for (const m of ['20261220000000_init', '20261223000000_super_admin', '20261224000000_saved_answers']) await db.exec(file(`../../supabase/migrations/${m}.sql`));
let passed = 0;
const ok = (n) => { passed++; console.log('ok  ', n); };
const q = async (s, p) => (await db.query(s, p)).rows;
const as = async (role, uid = '') => { await db.exec(`reset role; set role ${role}`); await q("select set_config('request.jwt.claim.sub', $1, false)", [uid]); };
const denied = (s, p, re) => assert.rejects(q(s, p), (e) => { assert.match(e.message, re); return true; });
const [A, B, C] = ['1', '2', '3'].map((d) => `${d.repeat(8)}-1111-1111-1111-111111111111`);
await q(`insert into auth.users values ('${A}','a@x',now(),'{"emitra_shop":"Shop A"}'), ('${B}','b@x',now(),'{}'), ('${C}','c@x',null,'{}')`);

await as('authenticated', C);
await denied('select public.emitra_create_my_shop()', [], /Verify your email/);
await as('authenticated', B);
await as('authenticated', A);
const a = (await q('select public.emitra_create_my_shop() id'))[0].id;
assert.equal((await q('select public.emitra_create_my_shop() id'))[0].id, a);
await as('authenticated', B);
const b = (await q('select public.emitra_create_my_shop() id'))[0].id;
ok('a shop needs a verified email; one shop per account');

await as('authenticated', A);
const cust = (await q("insert into public.emitra_customers (shop_id, full_name_en) values ($1, 'Ramesh') returning id", [a]))[0].id;
await q("insert into public.emitra_documents (shop_id, customer_id, file_name, storage_path, delete_after) values ($1, $2, 'x', 'p', current_date)", [a, cust]);
await q("insert into storage.objects (bucket_id, name) values ('emitra-docs', $1)", [`${a}/${cust}/d`]);
await q("insert into public.emitra_fill_sessions (shop_id, user_id, host) values ($1, $2, 'h')", [a, A]);
await q("insert into public.emitra_form_templates (shop_id, host, form_fingerprint) values ($1, 'h', 'f') on conflict (shop_id, form_fingerprint) do update set host = 'h2'", [a]);
await q("update public.emitra_shops set name = 'New name'");
await as('authenticated', B);
for (const t of ['public.emitra_customers', 'public.emitra_documents', 'public.emitra_fill_sessions', 'public.emitra_form_templates', 'storage.objects']) assert.equal((await q(`select 1 from ${t}`)).length, 0, t);
await denied('insert into public.emitra_customers (shop_id) values ($1)', [a], /row-level security/);
await denied("insert into public.emitra_shop_members values ($1, $2, 'owner')", [a, B], /permission denied/);
await as('anon');
await denied('select 1 from public.emitra_customers', [], /permission denied/);
ok('shops never see or change each other\'s data');

await as('authenticated', A);
for (const s of ['update public.emitra_shops set balance_inr = 999', 'update public.emitra_shops set free_docs_used = 0', 'update public.emitra_settings set free_docs = 99',
  `insert into public.emitra_orders (shop_id, plan_id, price_inr, credit_inr) values ('${a}', 'pro', 1, 999)`, `select public.emitra_ai_begin('${A}', 'read', 1)`,
  `select public.emitra_order_paid('${a}')`]) await denied(s, [], /permission denied/);
ok('a shop can\'t give itself balance, free scans or a paid order');

await as('service_role');
const begin = async (task = 'read', n = 5000, u = A) => (await q('select public.emitra_ai_begin($1, $2, $3) r', [u, task, n]))[0].r;
const finish = (id, i, o, good = true) => q('select public.emitra_ai_finish($1, $2, $3, $4)', [id, i, o, good]);
const shop = async () => (await q('select free_docs_used f, balance_inr::float b from public.emitra_shops where id = $1', [a]))[0];
assert.equal((await begin('read', 1, C)).error, 'verify');
const bad = await begin();
await finish(bad.id, 0, 0, false);
assert.equal((await shop()).f, 0); // a failed scan is given back
assert.equal((await begin('read', 50000)).error, 'pay'); // too long to be free
for (let i = 0; i < 10; i++) await finish((await begin()).id, 5000, 1000);
assert.deepEqual(await shop(), { f: 10, b: 0 });
assert.equal((await begin()).error, 'pay');
assert.ok((await begin('group')).id); // grouping the free documents still works
ok('10 free scans, failed ones not counted, then a plan is needed');

const order = (await q("insert into public.emitra_orders (shop_id, plan_id, price_inr, credit_inr) values ($1, 'starter', 199, 199) returning id", [a]))[0].id;
assert.equal((await q('select public.emitra_order_paid($1) r', [order]))[0].r, true);
assert.equal((await q('select public.emitra_order_paid($1) r', [order]))[0].r, false);
assert.equal((await shop()).b, 199); // added once
const u = await begin('read', 10000);
assert.equal((await shop()).b, 199 - 24); // 10000 in (Rs 8) + 4000 out (Rs 16) set aside
await finish(u.id, 10000, 1000);
await finish(u.id, 10000, 1000); // twice changes nothing
assert.equal((await shop()).b, 199 - 12); // charged what was used: Rs 8 + Rs 4
const stuck = await begin('read', 10000);
await q("update public.emitra_ai_usage set created_at = now() - interval '11 minutes' where id = $1", [stuck.id]);
await finish((await begin('read', 10000)).id, 0, 0, false);
assert.equal((await shop()).b, 187); // money held by a crashed call comes back
ok('plan credit added once; each scan charges the tokens it used; failed and stuck scans refunded');

// ---------- super admin ----------
const admin = async (f, ...a) => (await q(`select public.emitra_admin_${f}(${a.map((_, i) => '$' + (i + 1)).join(',')}) r`, a))[0].r;
const SAVE = { provider: 'claude', model: 'claude-opus-5-6', usd_per_million_input: 4, usd_per_million_output: 20, inr_per_usd: 100, free_docs: 10, inr_per_million_input: 800, inr_per_million_output: 4000 };
await admin('save_settings', { ...SAVE, key: ' sk-first-1111 ' });
await admin('save_settings', { ...SAVE, key: 'sk-second-2222' });
await admin('save_settings', SAVE); // no key typed: the saved one stays
assert.deepEqual((await q('select public.emitra_ai_in_use() r'))[0].r, { provider: 'claude', model: 'claude-opus-5-6', key: 'sk-second-2222' });
const shown = await admin('settings');
assert.deepEqual(shown.keys, { claude: '2222' });
assert.doesNotMatch(JSON.stringify(shown), /sk-second/);
await assert.rejects(admin('save_settings', { ...SAVE, provider: 'other' }), /check constraint/);
ok('AI settings: the key is replaced or kept, and only its last 4 letters are shown');

const paid = '44444444-4444-4444-8444-444444444444';
const add = (id, credit, received = 199) => admin('add_balance', id, a, 'starter', received, credit, 'cash', B);
assert.equal(+(await add(paid, 199)), 386);
assert.equal(+(await add(paid, 199)), 386); // the same button pressed twice
await assert.rejects(add('55555555-5555-4555-8555-555555555555', -1000), /does not have that much/);
await assert.rejects(add('55555555-5555-4555-8555-555555555555', 0), /Type an amount/);
assert.equal(+(await add('55555555-5555-4555-8555-555555555555', -86, 0)), 300);
ok('balance added by hand once per press, and never taken below zero');

const costly = await begin('read', 10000);
await q("select public.emitra_ai_finish($1, 10000, 1000, false, 'claude-opus-5-6', 'refused')", [costly.id]);
assert.equal((await shop()).b, 300); // the shop does not pay for a failed scan
const over = await admin('overview', new Date(Date.now() - 36e5), new Date(Date.now() + 36e5));
const row = over.shops.find((x) => x.id === a);
assert.equal(over.models.find((m) => m.model === 'claude-opus-5-6').spend, 6); // 10000 x $4 + 1000 x $20 per million, at Rs 100
assert.equal(over.totals.received, 398); // 199 from Razorpay and 199 in cash
assert.deepEqual([row.email, row.balance, row.documents, over.errors[0].error, over.waiting.length], ['a@x', 300, 11, 'refused', 0]);
assert.equal(over.totals.spend, over.days.reduce((n, d) => n + d.spend, 0));
assert.equal((await admin('shop', a)).orders.length, 3);
ok('overview: our AI cost (failed scans too), money received and each shop\'s use');

await as('authenticated', A);
for (const s of ['select * from public.emitra_admins', 'select * from public.emitra_ai_config', 'select spend_inr from public.emitra_ai_usage', 'select note from public.emitra_orders', 'select public.emitra_ai_in_use()',
  'select public.emitra_admin_settings()', "select public.emitra_admin_overview(now(), now())", `insert into public.emitra_admins values ('${A}')`,
  `select public.emitra_admin_add_balance('${a}', '${a}', null, 1, 1, null, null)`, 'select * from vault.decrypted_secrets']) await denied(s, [], /permission denied/);
assert.ok((await q('select task, is_free, cost_inr, input_tokens, output_tokens, created_at from public.emitra_ai_usage')).length); // their own use still shows
ok('a shop can\'t open anything of the super admin');

await as('service_role');
const saved = async (u, id) => (await q('select public.emitra_ai_saved($1, $2) r', [u, id]))[0].r;
for (const [id, v] of [['h1', 1], ['h1', 2], ['h2', 3]]) await q("select public.emitra_ai_save($1, $2, 'read', $3)", [A, id, { v }]);
assert.deepEqual([await saved(A, 'h1'), await saved(B, 'h1'), await saved(A, 'h9')], [{ v: 2 }, null, null]); // the newest, and only to the shop that asked
await as('authenticated', A);
for (const s of ['select * from public.emitra_ai_answers', `select public.emitra_ai_saved('${B}', 'h1')`, `select public.emitra_ai_save('${B}', 'h1', 'read', '{}')`]) await denied(s, [], /permission denied/);
await q("insert into public.emitra_documents (shop_id, customer_id, file_name, storage_path, delete_after, meta) values ($1, $2, 'y', 'p2', current_date, '{\"answer_id\":\"h1\"}')", [a, cust]);
await q("delete from public.emitra_documents where storage_path = 'p2'");
await as('service_role');
assert.deepEqual([await saved(A, 'h1'), await saved(A, 'h2')], [null, { v: 3 }]); // gone with its document
await q("update public.emitra_ai_answers set delete_after = current_date - 1");
assert.equal(await saved(A, 'h2'), null);
await q("select public.emitra_ai_save($1, 'h3', 'match', '{}')", [A]);
assert.equal((await q('select 1 from public.emitra_ai_answers')).length, 1); // old ones are cleared
ok('AI answers are saved per shop, given back only to it, and deleted with the document or after their time');

await db.exec('reset role');
assert.equal((await q('select 1 from public.shops')).length, 1);
assert.equal((await q('select private.is_shop_member(null) r'))[0].r, true);
ok('the other app\'s tables and functions are untouched');
console.log(`\n${passed} passed`);
