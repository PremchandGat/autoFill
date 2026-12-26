// A pretend Supabase client: tables are plain arrays, enough of the query
// builder for store.js, files in a Map. auth, rpc and functions come from the test.
export function fakeSupabase({ tables = {}, ...rest }) {
  const files = new Map();
  const from = (name) => {
    const rows = tables[name] ||= [];
    let act = 'select', payload, one = false, desc = null;
    const where = [];
    const run = () => {
      const hit = rows.filter((r) => where.every((f) => f(r)));
      if (act === 'insert') { const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), started_at: new Date().toISOString(), ...payload }; rows.push(row); return [row]; }
      if (act === 'upsert') { const old = rows.find((r) => (payload.id ? r.id === payload.id : r.form_fingerprint === payload.form_fingerprint)); if (old) return [Object.assign(old, payload)]; rows.push({ ...payload }); return [rows.at(-1)]; }
      if (act === 'update') return hit.map((r) => Object.assign(r, payload));
      if (act === 'delete') { for (const r of hit) rows.splice(rows.indexOf(r), 1); return hit; }
      return desc ? [...hit].sort((a, b) => String(b[desc] ?? '').localeCompare(String(a[desc] ?? ''))) : hit;
    };
    const q = new Proxy({}, { get: (_, m) => {
      if (m === 'then') return (ok, no) => Promise.resolve().then(() => { const r = structuredClone(run()); return { data: one ? r[0] : r, error: null }; }).then(ok, no);
      return (a, b) => {
        if (m === 'single') one = true;
        else if (m === 'eq') where.push((r) => !(a in r) || r[a] === b);
        else if (m === 'lt') where.push((r) => r[a] < b);
        else if (m === 'order') desc = b?.ascending === false ? a : null;
        else if (['insert', 'upsert', 'update', 'delete'].includes(m)) { act = m; payload = structuredClone(a); }
        return q;
      };
    } });
    return q;
  };
  return {
    from, files,
    storage: { from: () => ({
      upload: async (path, file) => { files.set(path, file); return { data: {}, error: null }; },
      download: async (path) => ({ data: files.get(path), error: null }),
      remove: async (paths) => { paths.forEach((p) => files.delete(p)); return { data: [], error: null }; },
    }) },
    ...rest,
  };
}
