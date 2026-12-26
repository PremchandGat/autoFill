// AI reading: the request each provider gets from the server function, what it
// reports back, and what the panel sends and does with the answer. No network.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(os.tmpdir(), 'eaf-ai-test');
mkdirSync(tmp, { recursive: true });
cpSync(path.resolve(here, '../../extension'), path.join(tmp, 'extension'), { recursive: true });
writeFileSync(path.join(tmp, 'extension/lib/docs.js'), `
export function kindOf(f){ const n=f.name.toLowerCase(); if(f.type.startsWith('image/'))return 'image'; if(n.endsWith('.pdf'))return 'pdf'; return 'text'; }
export async function extractText(f){ return kindOf(f)==='text' ? f.text() : ''; }
export async function fileToBase64(b){ return Buffer.from(await b.arrayBuffer()).toString('base64'); }
export async function fitImage(b){ return b; }
export async function compressPdf(b){ return b; }
export async function pdfPagesAsImages(){ return [new Blob(['page1'], { type: 'image/jpeg' })]; }
`);

writeFileSync(path.join(tmp, 'providers.mjs'), readFileSync(path.resolve(here, '../../supabase/functions/_shared/providers.js'), 'utf8').replace('npm:@anthropic-ai/sdk@1.24.0', import.meta.resolve('@anthropic-ai/sdk')));
globalThis.window = {};

// what every provider "answers": one good field, one unknown key, one empty value, a bad doc type
let answer = JSON.stringify({ doc_type: 'aadhaar', photo_box: [100, 120, 300, 420], signature_box: [5], fields: [
  { key: 'full_name', value_en: 'Ramesh Kumar', value_hi: 'रमेश कुमार', guessed: 'hi', confidence: 0.95 },
  { key: 'favourite_colour', value_en: 'blue', value_hi: '', confidence: 1 },
  { key: 'pan', value_en: '', value_hi: '', confidence: 1 },
], details: [
  { section: 'Hindi', label: 'Marks obtained', value: ' 78 ' }, { section: 'Hindi', label: 'Maximum marks', value: 100 },
  { section: '', label: 'Grand total', value: '' }, null, { label: 'Result', value: 'First Division' },
] });
let seen, busyOnce = false, calls = 0, stop = 'end_turn';
globalThis.fetch = async (url, init) => {
  calls++;
  seen = { url: String(url), headers: Object.fromEntries(new Headers(init.headers)), body: JSON.parse(init.body) };
  if (busyOnce) { busyOnce = false; return Response.json({ error: { message: 'busy' } }, { status: 429, headers: { 'retry-after': '1' } }); }
  if (seen.url.includes('anthropic')) {
    const ev = [
      ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 0 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 20 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  }
  if (seen.url.includes('generativelanguage')) return Response.json({ candidates: [{ content: { parts: [{ text: answer }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15, thoughtsTokenCount: 5 } });
  if (seen.headers.authorization === 'Bearer bad') return Response.json({ error: { message: 'Incorrect API key' } }, { status: 401 });
  return Response.json({ choices: [{ message: { content: '```json\n' + answer + '\n```' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
};

const { askJson, countTokens, takesPdf } = await import(pathToFileURL(path.join(tmp, 'providers.mjs')).href);
const { buildRequest } = await import(pathToFileURL(path.join(tmp, 'extension/lib/prompts.js')).href);
const { readDocument, groupDocuments, matchUnknownFields } = await import(pathToFileURL(path.join(tmp, 'extension/lib/ai.js')).href);
let passed = 0;
const ok = (name) => { passed++; console.log('ok  ', name); };

// ---------- the server's side ----------
const PDF = { kind: 'pdf', mime: 'application/pdf', b64: 'JVBERg==' }, JPG = { kind: 'image', mime: 'image/jpeg', b64: 'eA==' };
const ask = async (provider, part, model = 'model-x') => {
  const r = await askJson({ provider, model, key: 'k-' + provider }, buildRequest('read', { name: 'marks.pdf', parts: [part] }));
  assert.deepEqual([r.input, r.output, r.result.doc_type], [100, 20, 'aadhaar']); // tokens are what the shop pays for and we pay for
};

await ask('claude', PDF);
assert.match(seen.url, /^https:\/\/api\.anthropic\.com\/v1\/messages/);
assert.equal(seen.headers.authorization, 'Bearer k-claude');
assert.equal(seen.body.model, 'model-x');
assert.equal(seen.body.messages[0].content[0].type, 'document');
assert.equal(seen.body.output_config.format.type, 'json_schema');
assert.equal(seen.body.output_config.effort, 'low');
assert.match(seen.body.system, /transliterat/);
ok('Claude: PDF sent as a document, JSON schema, low effort, transliteration asked');

await ask('openai', JPG);
assert.equal(seen.url, 'https://api.openai.com/v1/chat/completions');
assert.equal(seen.headers.authorization, 'Bearer k-openai');
assert.match(seen.body.messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/);
assert.equal(seen.body.response_format.json_schema.strict, true);
await ask('openai', PDF);
assert.match(seen.body.messages[1].content[0].file.file_data, /^data:application\/pdf;base64,/);
ok('OpenAI: photo as image_url, PDF as file, strict JSON schema (code fences in the answer are fine)');

await ask('gemini', PDF);
assert.match(seen.url, /models\/model-x:generateContent$/);
assert.equal(seen.headers['x-goog-api-key'], 'k-gemini');
assert.equal(seen.body.contents[0].parts[0].inline_data.mime_type, 'application/pdf');
assert.equal(seen.body.generationConfig.responseMimeType, 'application/json');
ok('Gemini: PDF inline, JSON schema, thinking tokens counted');

await ask('deepseek', JPG);
assert.equal(seen.url, 'https://api.deepseek.com/chat/completions');
assert.equal(seen.body.response_format.type, 'json_object');
assert.match(seen.body.messages[0].content, /JSON only/);
assert.deepEqual([takesPdf({ provider: 'deepseek' }), takesPdf({ provider: 'gemini' })], [false, true]);
ok('DeepSeek: JSON shape in the prompt, no PDFs');

busyOnce = true; calls = 0;
await ask('gemini', JPG);
assert.equal(calls, 2);
await assert.rejects(askJson({ provider: 'deepseek', model: 'm', key: 'bad' }, buildRequest('read', { name: 'x', parts: [JPG] })), (e) => {
  assert.match(e.message, /DeepSeek 401: Incorrect API key/); // for the super admin
  assert.match(e.shown, /not working right now/); // for the shop
  assert.doesNotMatch(e.shown, /key/i);
  return true;
});
stop = 'refusal';
await assert.rejects(ask('claude', JPG), (e) => { assert.deepEqual(e.used, { input: 100, output: 20 }); return /declined/.test(e.shown); });
stop = 'end_turn';
ok('a busy provider is asked once more; a bad key is explained to the admin only; a refusal still counts as our cost');

const guess = await countTokens({ provider: 'gemini', model: 'm', key: 'k' }, buildRequest('read', { name: 'x', parts: [{ ...PDF, b64: 'A'.repeat(6_000_000) }] }));
assert.ok(guess > 40000, 'a 30-page PDF is not free: ' + guess);
ok('a long PDF is estimated above the free limit');

// ---------- the panel's side ----------
let sent = [];
const reply = {};
const store = { client: { functions: { invoke: async (name, { body }) => {
  sent.push({ name, body });
  const r = reply[body.task](body);
  return r.code ? { data: null, error: { name: 'FunctionsHttpError', message: 'x', context: Response.json({ error: r.error, code: r.code }, { status: 402 }) } } : { data: { result: r }, error: null };
} } } };
const photo = new File(['jpegbytes'], 'aadhaar.jpg', { type: 'image/jpeg' });
calls = 0;
reply.read = () => JSON.parse(answer);
const r = await readDocument(store, photo);
assert.equal(r.doc_type, 'aadhaar');
assert.deepEqual(r.fields.map((f) => [f.key, f.label !== undefined, f.value_hi, f.guessed]), [['full_name', true, 'रमेश कुमार', 'hi']]); // unknown key and empty value dropped
assert.deepEqual(r.details, [ // everything else on the paper; empty ones dropped
  { section: 'Hindi', label: 'Marks obtained', value: '78' }, { section: 'Hindi', label: 'Maximum marks', value: '100' }, { section: '', label: 'Result', value: 'First Division' }]);
assert.deepEqual(r.boxes, { photo: [100, 120, 300, 420], signature: null }); // a broken box is dropped
assert.match(sent[0].body.file_hash, /^[0-9a-f]{64}$/); // by which the server knows a file it has read
assert.equal(sent[0].body.again, false);
assert.deepEqual([sent[0].name, sent[0].body.task, sent[0].body.name, sent[0].body.parts[0].kind, calls], ['emitra-ai', 'read', 'aadhaar.jpg', 'image', 0]);
ok('documents go only to our server, and the answer is cleaned up');

const note = await readDocument(store, new File(['Name: Ramesh Kumar, Father: Suresh Chand'], 'note.txt', { type: 'text/plain' }));
assert.match(sent.at(-1).body.parts[0].text, /Suresh Chand/);
assert.match(note.text, /Suresh Chand/); // the file's own text is kept for copying
assert.deepEqual(note.boxes, { photo: null, signature: null }); // no picture seen: no photo to cut out
ok('a text file is sent as text and its own text kept; photo boxes only from pictures');

reply.read = () => ({ code: 'pay', error: 'Your free documents or balance are used up.' });
await assert.rejects(readDocument(store, photo), (e) => e.code === 'pay');
sent = [];
reply.read = (b) => (b.parts[0].kind === 'pdf' ? { code: 'nopdf', error: 'x' } : JSON.parse(answer));
const pdf = new File(['%PDF-1.4'], 'marksheet.pdf', { type: 'application/pdf' });
await readDocument(store, pdf); await readDocument(store, pdf);
assert.deepEqual(sent.map((x) => x.body.parts[0].kind), ['pdf', 'image', 'image']); // sent as pictures, and straight away the next time
ok('the panel hears when a plan is needed, and sends PDFs as pictures to an AI that can\'t take them');

reply.group = () => ({ people: [{ documents: [0, 2, 2, 9] }, { documents: [] }] });
const docs = [
  { name: 'a.jpg', doc_type: 'aadhaar', fields: [{ key: 'full_name', value_en: 'Ramesh', value_hi: '' }, { key: 'aadhaar', value_en: '2345 6789 0123', value_hi: '' }] },
  { name: 'b.jpg', doc_type: 'aadhaar', fields: [] },
  { name: 'c.pdf', doc_type: 'marksheet_10', fields: [] },
];
assert.deepEqual(await groupDocuments(store, docs), [[0, 2], [1]]); // bad and repeated numbers dropped, the missing one on its own
const groupText = buildRequest('group', { docs }).parts[0].text;
assert.match(groupText, /aadhaar=last 4: 0123/);
assert.doesNotMatch(groupText, /234567890123|2345 6789/); // the full Aadhaar is not given to the AI for grouping
ok('bulk: documents grouped by person, every document kept, full Aadhaar not sent to the AI');

reply.match = () => ({ matches: [{ fid: 'f1', key: 'district' }, { fid: 'f2', key: 'none' }, { fid: 'f3', key: 'made_up' }] });
assert.deepEqual(await matchUnknownFields(store, [{ fid: 'f1', label: 'Zila' }, { fid: 'f2', label: 'Remarks' }, { fid: 'f3', label: 'x' }]), [{ fid: 'f1', key: 'district' }]);
const detail = { id: 'd0', doc: '10th marksheet', section: 'HINDI (GENERAL)', label: 'Total Marks Obtained', value: '71' };
reply.match = () => ({ matches: [{ fid: 'f1', key: 'd0' }, { fid: 'f2', key: 'd9' }] });
assert.deepEqual(await matchUnknownFields(store, [{ fid: 'f1', label: 'Hindi Score' }, { fid: 'f2', label: 'x' }], [detail]), [{ fid: 'f1', key: 'd0' }]);
const matchText = buildRequest('match', sent.at(-1).body).parts[0].text;
assert.match(matchText, /d0: \[10th marksheet\] HINDI \(GENERAL\) · Total Marks Obtained/);
assert.doesNotMatch(matchText, /71/); // the names of the details, not their values
ok('unmatched form fields are matched from their labels, also to details of the documents');

for (const f of ['prompts.js', 'profile-keys.js', 'mask.js']) assert.equal(readFileSync(path.resolve(here, '../../supabase/functions/_shared', f), 'utf8'), readFileSync(path.resolve(here, '../../extension/lib', f), 'utf8'), f + ': run npm run sync');
assert.equal(readFileSync(path.resolve(here, '../../admin/supabase.umd.js'), 'utf8'), readFileSync(path.resolve(here, '../../extension/vendor/supabase.umd.js'), 'utf8'), 'supabase.umd.js: run npm run sync');
ok('the server has the same prompts as the extension, the portal the same Supabase library');

console.log(`\n${passed} passed`);
