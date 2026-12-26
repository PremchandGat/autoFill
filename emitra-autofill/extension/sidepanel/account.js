// Sign up, sign in with email and password, forgotten password,
// and the plan card (free documents, balance, plans, usage).

import { SUPPORT_EMAIL } from '../lib/config.js';

export const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function accountLine(shop) {
  if (!shop) return '';
  if (shop.balance > 0) return `${rupees(shop.balance)} left`;
  return shop.freeLeft ? `${shop.freeLeft} free document${shop.freeLeft === 1 ? '' : 's'} left` : 'Choose a plan';
}

// Kept while the panel is open, so going back and forth keeps what was typed.
const A = { screen: 'in', email: '', password: '', shop: '', busy: false, note: '' };

const FRIENDLY = {
  invalid_credentials: 'Wrong email or password.',
  user_already_exists: 'This email already has an account. Sign in instead.',
  weak_password: 'Choose a longer password: at least 8 characters.',
  over_email_send_rate_limit: 'Too many emails were sent. Wait some time and try again.',
  otp_expired: 'That code is wrong or too old. Send a new one.',
};

// ctx: { h, client, signedIn() } — signedIn runs after a successful sign-in.
export function renderAuth(view, ctx) {
  const { h, client } = ctx;
  const root = h('div');
  view.append(root);
  const go = (screen, note = '') => { A.screen = screen; A.note = note; draw(); };

  // Runs one step; shows its error on the form and keeps what was typed.
  const run = (fn) => async (e) => {
    e.preventDefault();
    if (A.busy) return;
    A.busy = true; A.note = ''; draw();
    try { await fn(); } catch (err) { A.note = FRIENDLY[err.code] || err.message || String(err); }
    A.busy = false; draw();
  };
  const must = ({ data, error }) => { if (error) throw error; return data; };
  const checkPassword = () => { if (A.password.length < 8) throw new Error(FRIENDLY.weak_password); };

  async function signIn() {
    const { error } = await client.auth.signInWithPassword({ email: A.email.trim(), password: A.password });
    if (error?.code === 'email_not_confirmed') { A.screen = 'verify'; throw new Error('Verify your email first: type the code we sent to it.'); }
    if (error) throw error;
    await ctx.signedIn();
    Object.assign(A, { screen: 'in', password: '' });
  }
  async function signUp() {
    if (!A.shop.trim()) throw new Error('Type your shop name.');
    if (!/^\S+@\S+\.\S+$/.test(A.email.trim())) throw new Error('Type a valid email.');
    checkPassword();
    const d = must(await client.auth.signUp({ email: A.email.trim(), password: A.password, options: { data: { emitra_shop: A.shop.trim() } } }));
    if (d.user && d.user.identities?.length === 0) throw Object.assign(new Error(), { code: 'user_already_exists' });
    A.screen = 'verify';
  }

  const field = (label, key, attrs = {}) => {
    const inp = h('input', { type: 'text', value: A[key], required: true, ...attrs, oninput: () => { A[key] = inp.value; } });
    return h('label', { class: 'field' }, h('span', {}, label), inp);
  };
  const submit = (text) => h('button', { class: 'primary wide', type: 'submit', disabled: A.busy }, A.busy ? 'Please wait…' : text);
  const link = (text, onclick) => h('button', { type: 'button', class: 'link', onclick }, text);
  const newPassword = () => field('Password (at least 8 characters)', 'password', { type: 'password', autocomplete: 'new-password' });

  function draw() {
    let code;
    const codeField = (required) => h('label', { class: 'field' }, h('span', {}, 'Code from the email'), code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required }));
    const screens = {
      in: () => h('form', { onsubmit: run(signIn) }, h('h3', {}, 'Sign in'),
        field('Email', 'email', { type: 'email', autocomplete: 'username' }),
        field('Password', 'password', { type: 'password', autocomplete: 'current-password' }),
        submit('Sign in'),
        h('div', { class: 'row' }, link('Create account', () => go('up')), h('span', { class: 'grow' }), link('Forgot password?', () => go('forgot')))),
      up: () => h('form', { onsubmit: run(signUp) }, h('h3', {}, 'Create your account'),
        h('p', { class: 'muted small' }, 'Your first documents are free to scan and fill. No payment needed to start.'),
        field('Shop name', 'shop', { autocomplete: 'organization' }),
        field('Email (we send a code to verify it)', 'email', { type: 'email', autocomplete: 'email' }),
        newPassword(), submit('Create account'), link('I already have an account', () => go('in'))),
      verify: () => h('form', { onsubmit: run(async () => {
        if (code.value.trim()) must(await client.auth.verifyOtp({ email: A.email.trim(), token: code.value.trim(), type: 'signup' }));
        await signIn();
      }) }, h('h3', {}, 'Verify your email'),
        h('p', {}, 'We sent a code to ', h('strong', {}, A.email.trim()), '. Type it here, then press Continue. If it does not come in a minute, check the spam folder.'),
        codeField(false), submit('Continue'),
        h('div', { class: 'row' }, link('Send a new code', run(async () => { must(await client.auth.resend({ type: 'signup', email: A.email.trim() })); throw new Error('A new code is on its way. Use the newest one, and check the spam folder too.'); })),
          h('span', { class: 'grow' }), link('Back to sign in', () => go('in')))),
      forgot: () => h('form', { onsubmit: run(async () => {
        must(await client.auth.resetPasswordForEmail(A.email.trim()));
        Object.assign(A, { screen: 'reset', password: '' });
      }) }, h('h3', {}, 'Forgot password'), field('Your email', 'email', { type: 'email', autocomplete: 'email' }), submit('Send me a code'), link('Back to sign in', () => go('in'))),
      reset: () => h('form', { onsubmit: run(async () => {
        checkPassword();
        must(await client.auth.verifyOtp({ email: A.email.trim(), token: code.value.trim(), type: 'recovery' }));
        must(await client.auth.updateUser({ password: A.password }));
        await signIn();
      }) }, h('h3', {}, 'Set a new password'), h('p', {}, 'If ', h('strong', {}, A.email.trim()), ' has an account, a code is on its way to it.'),
        codeField(true), newPassword(), submit('Save and sign in'), link('Back to sign in', () => go('in'))),
    };
    root.replaceChildren(h('div', { class: 'card auth' }, screens[A.screen](), A.note ? h('div', { class: 'notice small', role: 'alert' }, A.note) : null));
  }
  draw();
}

// ---------- plan card ----------
let watching = null; // timer while a payment page is open

// ctx: { h, toast, store, shop, email, refresh() } — refresh reloads the balance and redraws.
export async function planCard(ctx) {
  const { h, toast, store, shop, email } = ctx;
  const [plans, usage] = await Promise.all([store.plans(), store.usage()]);
  const check = async (quiet) => {
    const { paid } = await store.checkPayments();
    if (paid) { clearInterval(watching); watching = null; await ctx.refresh(); toast('Payment received. Your balance is updated.', 5000); } else if (!quiet) toast('No new payment found yet. It can take a minute.', 4000);
  };
  const buy = async (plan) => {
    const { url } = await store.buyPlan(plan.id);
    await chrome.tabs.create({ url });
    clearInterval(watching);
    const until = Date.now() + 15 * 60e3;
    watching = setInterval(() => { if (Date.now() > until) clearInterval(watching); else check(true).catch(() => {}); }, 6000);
    toast('Pay in the new tab. Your balance updates here by itself.', 6000);
  };
  const safely = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { toast(err.message, 5000); } b.disabled = false; };
  const name = { read: 'Document', group: 'Sorting documents', match: 'Form fields' };
  // The account's email is in the message, so the shop can be found in the admin portal.
  const mailto = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('e-Mitra Autofill plan')}&body=${encodeURIComponent(`Please add a plan to my shop.\n\nShop: ${shop.name}\nAccount email: ${email}\nPlan (${plans.map((p) => `${p.name} ₹${p.price_inr}`).join(', ')}): `)}`;
  return h('section', { class: 'card', id: 'plan' }, h('h3', {}, 'Plan and balance'),
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('div', { class: 'muted small' }, 'Balance'), h('div', { class: 'stat' }, rupees(shop.balance))),
      h('div', { class: 'grow' }, h('div', { class: 'muted small' }, 'Free documents left'), h('div', { class: 'stat' }, `${shop.freeLeft} of ${shop.freeDocs}`))),
    h('p', { class: 'muted small' }, 'A plan adds balance. Each scan uses up only what the AI really read and wrote: a photo costs little, a long PDF costs more. Filling forms with saved customers is free. The balance does not expire and nothing is charged by itself.'),
    plans.map((p) => h('div', { class: 'row plan' }, h('div', { class: 'grow' }, h('strong', {}, p.name), h('div', { class: 'muted small' }, `Adds ${rupees(p.credit_inr)} of balance`)),
      h('button', { class: 'primary', onclick: safely(() => buy(p)) }, `Pay ₹${Number(p.price_inr).toLocaleString('en-IN')}`))),
    h('div', { class: 'row end' }, h('button', { class: 'small', onclick: safely(() => check(false)) }, 'I have paid: check now')),
    h('div', { class: 'notice' }, h('strong', {}, 'Want to pay by UPI or cash?'), h('div', {}, 'Email us your shop\'s account email (', email, ') and the plan you want. We add the balance for you.'),
      h('div', { class: 'row' }, h('a', { class: 'grow', href: mailto, target: '_blank' }, SUPPORT_EMAIL),
        h('button', { class: 'small', onclick: safely(async () => { await navigator.clipboard.writeText(SUPPORT_EMAIL); toast('Email address copied'); }) }, 'Copy'))),
    usage.length ? h('details', { class: 'small' }, h('summary', {}, 'Recent use'),
      usage.map((u) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${name[u.task]} · ${new Date(u.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`),
        h('span', { class: 'muted' }, `${(u.input_tokens + u.output_tokens).toLocaleString('en-IN')} tokens`), h('span', {}, u.is_free ? 'Free' : rupees(u.cost_inr))))) : null);
}
