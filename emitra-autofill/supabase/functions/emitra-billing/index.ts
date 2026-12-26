// Plans through Razorpay payment links (UPI, cards, net banking).
//   { action: 'buy', plan_id } -> { url } to open in a tab
//   { action: 'check' }        -> { paid } plans newly paid; asks Razorpay, never trusts the panel
import { env, must, serve, serviceClient, Shown, signedIn } from '../_shared/http.ts';

async function razorpay(path: string, body?: unknown) {
  const res = await fetch('https://api.razorpay.com/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Basic ' + btoa(env('EMITRA_RAZORPAY_KEY_ID') + ':' + env('EMITRA_RAZORPAY_KEY_SECRET')), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('razorpay', path, res.status, j); throw new Shown('The payment service is not answering. Try again in a minute.', 502); }
  return j;
}

serve(async (req) => {
  const svc = serviceClient();
  const user = await signedIn(req, svc);
  const { action, plan_id } = await req.json();
  const shop = must(await svc.from('emitra_shops').select('id, name').eq('owner_id', user.id).maybeSingle());
  if (!shop) throw new Shown('Only the shop owner can buy a plan.', 403);

  if (action === 'buy') {
    const plan = must(await svc.from('emitra_plans').select('*').eq('id', String(plan_id)).eq('active', true).maybeSingle());
    if (!plan) throw new Shown('This plan is no longer available.');
    if (!Deno.env.get('EMITRA_RAZORPAY_KEY_ID') || !Deno.env.get('EMITRA_RAZORPAY_KEY_SECRET')) throw new Shown('Online payment is not ready yet. Write to the email below to get this plan.', 503);
    const order = must(await svc.from('emitra_orders').insert({ shop_id: shop.id, plan_id: plan.id, price_inr: plan.price_inr, credit_inr: plan.credit_inr }).select().single());
    const link = await razorpay('payment_links', {
      amount: Math.round(plan.price_inr * 100), currency: 'INR', accept_partial: false, reference_id: order.id,
      description: `e-Mitra Autofill: ${plan.name} plan`,
      customer: { name: shop.name, email: user.email },
    });
    must(await svc.from('emitra_orders').update({ razorpay_link_id: link.id }).eq('id', order.id));
    return { url: link.short_url };
  }

  if (action === 'check') {
    const open = must(await svc.from('emitra_orders').select('id, price_inr, razorpay_link_id').eq('shop_id', shop.id).eq('status', 'created')
      .not('razorpay_link_id', 'is', null).order('created_at', { ascending: false }).limit(10));
    let paid = 0;
    for (const o of open ?? []) {
      const link = await razorpay('payment_links/' + o.razorpay_link_id);
      if (link.status === 'paid' && link.amount_paid >= Math.round(o.price_inr * 100)) {
        if (must(await svc.rpc('emitra_order_paid', { p_order: o.id }))) paid++;
      } else if (['expired', 'cancelled'].includes(link.status)) await svc.from('emitra_orders').update({ status: 'closed' }).eq('id', o.id).eq('status', 'created');
    }
    return { paid };
  }
  throw new Shown('Bad request');
});
