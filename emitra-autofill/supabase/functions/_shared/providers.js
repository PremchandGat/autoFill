// Calls the AI provider picked in the super admin portal. ai: { provider, model, key }.
// req: { system, schema, parts, maxTokens, fileName } from prompts.js.
import Anthropic from 'npm:@anthropic-ai/sdk@1.24.0';

const LIMIT = 120_000; // the server stops a request at 150 s on the free Supabase plan
const NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', deepseek: 'DeepSeek' };

// message: for the super admin. shown: for the shop. used: tokens we pay for anyway.
export class AiError extends Error {
  constructor(shown, message, status = 502, used = { input: 0, output: 0 }) { super(message); this.shown = shown; this.status = status; this.used = used; }
}
const BUSY = 'The AI is busy. Try again in a minute.';
const BROKEN = 'AI reading is not working right now. Please tell the e-Mitra Autofill support.';
const DECLINED = 'The AI declined to read this document.';
const UNFINISHED = 'The AI answer was incomplete. Try again.';
const UNREADABLE = 'This file could not be opened. Check it is a normal PDF or picture, without a password.';
const forStatus = (s, detail) => new AiError(s === 429 || s >= 500 ? BUSY : s === 400 || s === 413 ? UNREADABLE : BROKEN, detail, s === 429 || s >= 500 ? 503 : s === 400 || s === 413 ? 400 : 502);

export const takesPdf = (ai) => ai.provider !== 'deepseek';

const claude = (ai) => new Anthropic({ apiKey: ai.key, timeout: LIMIT, maxRetries: 1 });
const claudeMessages = (r) => [{
  role: 'user',
  content: r.parts.map((p) => p.kind === 'text' ? { type: 'text', text: p.text }
    : { type: p.kind === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: p.mime, data: p.b64 } }),
}];
const claudeError = (e) => e instanceof Anthropic.APIError ? forStatus(e.status ?? 503, `Claude ${e.status ?? 'no answer'}: ${e.message}`) : e;

// How many tokens a request will read: decides free or paid and what to set aside.
// The real count is charged afterwards.
// ponytail: a guess for everyone but Claude (page count from the file's size); use each provider's own counter if it is often far off.
export async function countTokens(ai, r) {
  if (ai.provider === 'claude') {
    try { return (await claude(ai).messages.countTokens({ model: ai.model, system: r.system, messages: claudeMessages(r) })).input_tokens; } catch (e) {
      if (e?.status === 400) throw claudeError(e);
    } // any other problem: guess, and let the real call report it
  }
  return Math.ceil((r.system.length + JSON.stringify(r.schema).length) / 3 + r.parts.reduce((n, p) => n + (p.kind === 'text' ? p.text.length / 2 : p.kind === 'pdf' ? 1500 * Math.max(1, p.b64.length / 200_000) : 1500), 0));
}

async function askClaude(ai, r) {
  let msg;
  try {
    msg = await claude(ai).beta.messages.stream({
      model: ai.model, max_tokens: r.maxTokens,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      system: r.system,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: r.schema } }, // reading: low effort is enough and much faster
      messages: claudeMessages(r),
    }).finalMessage();
  } catch (e) { throw claudeError(e); }
  const used = { input: msg.usage.input_tokens, output: msg.usage.output_tokens };
  if (msg.stop_reason === 'refusal') throw new AiError(DECLINED, 'Claude declined the document', 422, used);
  if (msg.stop_reason !== 'end_turn') throw new AiError(UNFINISHED, 'Claude stopped early: ' + msg.stop_reason, 502, used);
  return { text: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), used };
}

async function post(ai, url, headers, body) {
  const who = NAMES[ai.provider], end = Date.now() + LIMIT;
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.max(1000, end - Date.now())) });
    } catch (e) { throw new AiError(BUSY, `${who}: ${e.name === 'TimeoutError' ? 'no answer in 2 minutes' : e.message}`, 503); }
    const j = await res.json().catch(() => ({}));
    if (res.ok) return j;
    if ((res.status === 429 || res.status >= 500) && attempt === 0) { await new Promise((ok) => setTimeout(ok, Math.min(5, Number(res.headers.get('retry-after')) || 2) * 1000)); continue; }
    throw forStatus(res.status, `${who} ${res.status}: ${j.error?.message || res.statusText}`);
  }
}

// OpenAI and DeepSeek share the Chat Completions format.
const chatParts = (r) => r.parts.map((p) => p.kind === 'text' ? { type: 'text', text: p.text }
  : p.kind === 'pdf' ? { type: 'file', file: { filename: r.fileName || 'document.pdf', file_data: `data:${p.mime};base64,${p.b64}` } }
  : { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.b64}` } });
function chatAnswer(j, who) {
  const c = j.choices?.[0], used = { input: j.usage?.prompt_tokens || 0, output: j.usage?.completion_tokens || 0 };
  if (c?.message?.refusal) throw new AiError(DECLINED, who + ' declined the document', 422, used);
  if (c?.finish_reason !== 'stop' || !c.message?.content) throw new AiError(UNFINISHED, `${who} stopped early: ${c?.finish_reason || 'empty answer'}`, 502, used);
  return { text: c.message.content, used };
}
const askOpenAI = async (ai, r) => chatAnswer(await post(ai, 'https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${ai.key}` }, {
  model: ai.model, max_completion_tokens: r.maxTokens,
  messages: [{ role: 'system', content: r.system }, { role: 'user', content: chatParts(r) }],
  response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: r.schema } },
}), 'OpenAI');
// DeepSeek does not enforce the schema, so it goes in the prompt; the panel checks the answer.
const askDeepSeek = async (ai, r) => chatAnswer(await post(ai, 'https://api.deepseek.com/chat/completions', { authorization: `Bearer ${ai.key}` }, {
  model: ai.model, max_tokens: Math.min(r.maxTokens, 8192),
  messages: [{ role: 'system', content: `${r.system}\n\nReply with JSON only, matching this JSON Schema:\n${JSON.stringify(r.schema)}` }, { role: 'user', content: chatParts(r) }],
  response_format: { type: 'json_object' },
}), 'DeepSeek');

async function askGemini(ai, r) {
  const j = await post(ai, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ai.model)}:generateContent`, { 'x-goog-api-key': ai.key }, {
    systemInstruction: { parts: [{ text: r.system }] },
    contents: [{ role: 'user', parts: r.parts.map((p) => p.kind === 'text' ? { text: p.text } : { inline_data: { mime_type: p.mime, data: p.b64 } }) }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: r.schema, maxOutputTokens: r.maxTokens },
  });
  const m = j.usageMetadata || {}, used = { input: m.promptTokenCount || 0, output: (m.candidatesTokenCount || 0) + (m.thoughtsTokenCount || 0) };
  const c = j.candidates?.[0];
  if (j.promptFeedback?.blockReason) throw new AiError(DECLINED, 'Gemini declined: ' + j.promptFeedback.blockReason, 422, used);
  const text = (c?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (c?.finishReason !== 'STOP' || !text) throw new AiError(UNFINISHED, 'Gemini stopped early: ' + (c?.finishReason || 'empty answer'), 502, used);
  return { text, used };
}

const ASK = { claude: askClaude, openai: askOpenAI, gemini: askGemini, deepseek: askDeepSeek };
export async function askJson(ai, r) {
  const { text, used } = await ASK[ai.provider](ai, r);
  try { return { result: JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')), ...used }; } catch (_) { throw new AiError(UNFINISHED, `${NAMES[ai.provider]}: the answer was not JSON`, 502, used); }
}
