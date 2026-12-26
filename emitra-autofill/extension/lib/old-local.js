// Customers saved by the first version, which kept everything on this PC
// (IndexedDB "eaf"). Moved into the account once, or deleted.
const ask = (req) => new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); });

async function open() {
  if (!(await indexedDB.databases()).some((d) => d.name === 'eaf')) return null;
  const db = await ask(indexedDB.open('eaf'));
  if (db.objectStoreNames.contains('customers')) return db;
  db.close();
  return null;
}
const all = (db, store) => ask(db.transaction(store).objectStore(store).getAll());

export async function oldCustomerCount() {
  const db = await open();
  if (!db) return 0;
  const n = (await all(db, 'customers')).length;
  db.close();
  return n;
}
export const deleteOldCustomers = () => ask(indexedDB.deleteDatabase('eaf'));

// Each customer is removed here only after it is saved in the account, so a
// broken connection loses nothing and the next try goes on from there.
export async function moveOldCustomers(store, cfg) {
  const db = await open();
  if (!db) return 0;
  let n = 0;
  try {
    const docs = await all(db, 'documents');
    for (const c of await all(db, 'customers')) {
      await store.saveCustomer(c, cfg);
      const drop = async (name, id) => ask(db.transaction(name, 'readwrite').objectStore(name).delete(id));
      for (const d of docs.filter((x) => x.customer_id === c.id)) {
        const blob = await ask(db.transaction('blobs').objectStore('blobs').get(d.id));
        if (blob) {
          const saved = await store.addDocument(c.id, new File([blob], d.name, { type: d.mime || blob.type }), {}, cfg);
          await store.updateDocument({ ...saved, doc_type: d.doc_type, status: d.status, text: d.text, fields: d.fields, boxes: d.boxes, derived_from: d.derived_from });
        }
        await drop('blobs', d.id); await drop('documents', d.id);
      }
      await drop('customers', c.id);
      n++;
    }
  } finally { db.close(); }
  await deleteOldCustomers();
  return n;
}
