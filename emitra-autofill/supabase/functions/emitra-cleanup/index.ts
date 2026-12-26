// Daily clean-up: deletes documents past their delete date (file and row) and
// customers past theirs. Called by pg_cron with EMITRA_CRON_SECRET.
import { json, serviceClient, env } from '../_shared/http.ts';

Deno.serve(async (req) => {
  if (req.headers.get('Authorization') !== `Bearer ${env('EMITRA_CRON_SECRET')}`) return json({ error: 'forbidden' }, 403);
  const svc = serviceClient();
  const today = new Date().toISOString().slice(0, 10);
  let docs = 0, customers = 0;

  const { data: oldCustomers } = await svc.from('emitra_customers').select('id').lt('delete_after', today).limit(500);
  const customerIds = (oldCustomers || []).map((c) => c.id);

  // documents that expired, plus all documents of expiring customers
  const expired = await svc.from('emitra_documents').select('id, storage_path').lt('delete_after', today).limit(1000);
  const ofCustomers = customerIds.length ? await svc.from('emitra_documents').select('id, storage_path').in('customer_id', customerIds) : { data: [] };
  const all = [...(expired.data || []), ...(ofCustomers.data || [])];
  for (let i = 0; i < all.length; i += 100) {
    const chunk = all.slice(i, i + 100);
    const { error } = await svc.storage.from('emitra-docs').remove(chunk.map((d) => d.storage_path));
    if (error) return json({ error: error.message, docs, customers }, 500);
    await svc.from('emitra_documents').delete().in('id', chunk.map((d) => d.id));
    docs += chunk.length;
  }
  if (customerIds.length) {
    await svc.from('emitra_customers').delete().in('id', customerIds);
    customers = customerIds.length;
  }
  return json({ ok: true, docs, customers });
});
