// Shared helpers for the Edge Functions.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.1';

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

// An error whose message is meant for the shop. code tells the panel what to do.
export class Shown extends Error {
  constructor(message: string, public status = 400, public code = '') { super(message); }
}

// Wrap a POST handler: CORS, and only messages meant for the shop leave the server.
export function serve(handler: (req: Request) => Promise<unknown>): void {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
    try {
      return json(await handler(req));
    } catch (e) {
      if (e instanceof Shown) return json({ error: e.message, code: e.code || 'error' }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server. Try again in a minute.', code: 'error' }, 500);
    }
  });
}

export function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing secret ${name}`);
  return v;
}

// Bypasses row level security: always filter by the caller.
export const serviceClient = (): SupabaseClient =>
  createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });

// The signed-in, verified user who sent this request.
export async function signedIn(req: Request, svc: SupabaseClient) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data } = token ? await svc.auth.getUser(token) : { data: { user: null } };
  if (!data.user) throw new Shown('Sign in again.', 401, 'signin');
  if (!data.user.email_confirmed_at) throw new Shown('Verify your email first.', 403, 'verify');
  return data.user;
}

// deno-lint-ignore no-explicit-any
export function must<T = any>({ data, error }: { data: T; error: unknown }): T {
  if (error) throw error;
  return data;
}
