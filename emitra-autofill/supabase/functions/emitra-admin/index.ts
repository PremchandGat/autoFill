// The super admin portal's only door: everything it shows or changes goes
// through here, and only for accounts listed in emitra_admins.
import { must, serve, serviceClient, Shown, signedIn } from '../_shared/http.ts';
// @ts-ignore plain JavaScript
import { AiError, askJson } from '../_shared/providers.js';
// @ts-ignore plain JavaScript shared with the extension
import { buildRequest } from '../_shared/prompts.js';

serve(async (req) => {
  const svc = serviceClient();
  const user = await signedIn(req, svc);
  if (!must(await svc.from('emitra_admins').select('user_id').eq('user_id', user.id).maybeSingle())) throw new Shown('This account is not a super admin.', 403, 'notadmin');

  // deno-lint-ignore no-explicit-any
  const rpc = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const { data, error } = await svc.rpc('emitra_admin_' + name, args);
    if (error?.code === 'P0001') throw new Shown(error.message); // written for the admin in the SQL
    if (/^2[23]/.test(error?.code ?? '')) { console.error(error); throw new Shown('One of the values is missing or out of range.'); }
    if (error) throw error;
    return data;
  };

  const b = await req.json();
  switch (b.action) {
    case 'overview': return await rpc('overview', { p_from: b.from, p_to: b.to });
    case 'shop': return await rpc('shop', { p_shop: b.shop_id });
    case 'add_balance': return { balance: await rpc('add_balance', { p_order: b.order_id, p_shop: b.shop_id, p_plan: b.plan_id || null, p_paid: b.paid, p_credit: b.credit, p_note: b.note || null, p_admin: user.id }) };
    case 'settings': return await rpc('settings');
    case 'save_settings': await rpc('save_settings', { p: b.settings }); return await rpc('settings');
    case 'test_ai': { // one tiny question, to see that the key and model work
      const ai = must(await svc.rpc('emitra_ai_in_use'));
      if (!ai.key) throw new Shown('Save an API key first.');
      try {
        const r = await askJson(ai, buildRequest('match', { fields: [{ fid: 'f1', label: 'Father name', type: 'text' }] }));
        return { model: ai.model, input: r.input, output: r.output };
      } catch (e) { throw e instanceof AiError ? new Shown(e.message) : e; }
    }
  }
  throw new Shown('Bad request');
});
