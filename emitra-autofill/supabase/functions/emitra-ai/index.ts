// All AI work for signed-in shops: read a document, group documents by person,
// match form fields. The request is built here (prompts.js), so this can't be
// used for anything else. Uses a free scan or charges the shop's balance. The
// provider, model and key are the ones saved in the super admin portal.
// Every answer is saved: asked the same again, the shop gets it back for free.
import { must, serve, serviceClient, Shown, signedIn } from '../_shared/http.ts';
// @ts-ignore plain JavaScript
import { AiError, askJson, countTokens, takesPdf } from '../_shared/providers.js';
// @ts-ignore plain JavaScript shared with the extension
import { buildRequest } from '../_shared/prompts.js';
// @ts-ignore plain JavaScript shared with the extension
import { maskAadhaar } from '../_shared/mask.js';

const REFUSED: Record<string, [string, number]> = {
  pay: ['Your free documents or balance are used up. Choose a plan to go on.', 402],
  verify: ['Verify your email and sign in first.', 403],
  slow: ['Too many documents failed in the last hour. Try again later.', 429],
};
const IMAGES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// deno-lint-ignore no-explicit-any
function checked(body: any): any {
  const { task } = body;
  if (task === 'group' && Array.isArray(body.docs) && body.docs.length) return { docs: body.docs };
  if (task === 'match' && Array.isArray(body.fields) && body.fields.length) return { fields: body.fields, details: Array.isArray(body.details) ? body.details : [] };
  if (task === 'read' && Array.isArray(body.parts) && body.parts.length >= 1 && body.parts.length <= 3) {
    // deno-lint-ignore no-explicit-any
    const parts = body.parts.map((p: any) => {
      if (p?.kind === 'text') return { kind: 'text', text: String(p.text).slice(0, 61000) };
      const mime = p?.kind === 'pdf' ? 'application/pdf' : String(p?.mime);
      if (typeof p?.b64 !== 'string' || (p.kind !== 'pdf' && !IMAGES.includes(mime))) throw new Shown('This file type can\'t be read. Use PDF, JPG, PNG, WEBP or Word.');
      return { kind: p.kind === 'pdf' ? 'pdf' : 'image', mime, b64: p.b64 };
    });
    return { name: String(body.name || 'document'), parts };
  }
  throw new Shown('Bad request');
}

// Goes on if the panel is closed meanwhile, so that a paid answer is saved.
// deno-lint-ignore no-explicit-any
const seeThrough = <T>(work: Promise<T>): Promise<T> => { (globalThis as any).EdgeRuntime?.waitUntil(work.catch(() => {})); return work; };

async function sha256(text: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

serve((req) => seeThrough(answer(req)));

async function answer(req: Request) {
  if (Number(req.headers.get('content-length') || 0) > 12_000_000) throw new Shown('This file is too big. Make it smaller in Tools first.', 413);
  const svc = serviceClient();
  const user = await signedIn(req, svc);
  const body = await req.json();
  const request = buildRequest(body.task, checked(body));
  // new instructions give a new id: old answers are then not used any more
  const id = await sha256(request.system + '\n' + (body.task === 'read' && /^[0-9a-f]{64}$/.test(body.file_hash) ? body.file_hash : JSON.stringify(request.parts)));
  if (body.again !== true) {
    const { data } = await svc.rpc('emitra_ai_saved', { p_user: user.id, p_id: id });
    if (data) return { result: data, answer_id: id, saved: true };
  }
  const ai = must(await svc.rpc('emitra_ai_in_use'));
  if (!ai.key) throw new Shown('AI reading is not set up yet. Please tell the e-Mitra Autofill support.', 503);
  // deno-lint-ignore no-explicit-any
  if (!takesPdf(ai) && request.parts.some((p: any) => p.kind === 'pdf')) throw new Shown('PDFs must be sent as pictures.', 409, 'nopdf'); // the panel does so and asks again

  const tokens = await countTokens(ai, request).catch((e: unknown) => { throw e instanceof AiError ? new Shown(e.shown, e.status) : e; });
  const begun = must(await svc.rpc('emitra_ai_begin', { p_user: user.id, p_task: body.task, p_in: tokens }));
  if (begun.error) { const [message, status] = REFUSED[begun.error]; throw new Shown(message, status, begun.error); }
  const finish = (used: { input: number; output: number }, ok: boolean, error: string | null = null) =>
    svc.rpc('emitra_ai_finish', { p_id: begun.id, p_in: used.input, p_out: used.output, p_ok: ok, p_model: ai.model, p_error: error });
  let r;
  try { r = await askJson(ai, request); } catch (e) {
    await finish(e instanceof AiError ? e.used : { input: 0, output: 0 }, false, e instanceof Error ? e.message : String(e));
    throw e instanceof AiError ? new Shown(e.shown, e.status) : e;
  }
  must(await finish(r, true));
  const { error } = await svc.rpc('emitra_ai_save', { p_user: user.id, p_id: id, p_task: body.task, p_answer: body.task === 'read' ? maskAadhaar(r.result) : r.result });
  if (error) console.error('answer not saved', error); // the shop still gets it
  return { result: r.result, answer_id: id };
}
