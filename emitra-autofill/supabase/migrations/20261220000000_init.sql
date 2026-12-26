-- e-Mitra Autofill: first schema.
-- Paste into the project's SQL editor and press Run (once), or `supabase db push`.
-- Every name starts with emitra_, so it can share a Supabase project with
-- another app without touching that app's tables, functions or files.
-- All or nothing: if any line fails, nothing is changed.
--
-- Everything belongs to a shop. Row level security lets a signed-in user see
-- only rows of the shops they are a member of. Balance, free scans, orders and
-- usage are read-only to shops: only the Edge Functions (service role) change them.

begin;

create schema if not exists emitra_private;

-- ---------- prices, plans and shops ----------
-- CHANGE PRICES HERE (or later in the Table Editor). One row.
create table public.emitra_settings (
  id boolean primary key default true check (id),
  free_docs int not null default 10,              -- documents a new shop can scan for free
  free_extras int not null default 20,            -- free "whose document is whose" and form-label questions
  free_max_tokens int not null default 40000,     -- a longer document needs a balance
  inr_per_million_input numeric not null default 800,   -- what shops pay per 1M tokens read
  inr_per_million_output numeric not null default 4000  -- what shops pay per 1M tokens written
);
insert into public.emitra_settings default values;

-- A plan is a one-time payment that adds credit; scans use the credit up.
create table public.emitra_plans (
  id text primary key,
  name text not null,
  price_inr numeric(10,2) not null check (price_inr >= 1),
  credit_inr numeric(10,2) not null check (credit_inr > 0),
  active boolean not null default true
);
insert into public.emitra_plans (id, name, price_inr, credit_inr) values
  ('starter', 'Starter', 199, 199),
  ('pro',     'Pro',     499, 525),
  ('shop',    'Shop',    999, 1100);

create table public.emitra_shops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  free_docs_used int not null default 0,
  free_extras_used int not null default 0,
  balance_inr numeric(12,4) not null default 0,
  doc_retention_days int not null default 30 check (doc_retention_days between 1 and 365),
  created_at timestamptz not null default now()
);

create table public.emitra_shop_members (
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'operator')),
  created_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);
create index emitra_shop_members_user_id_idx on public.emitra_shop_members (user_id);

-- ---------- customers and documents ----------
create table public.emitra_families (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  label text,
  jan_aadhaar_id text,
  created_at timestamptz not null default now()
);
create index emitra_families_shop_id_idx on public.emitra_families (shop_id);

create table public.emitra_customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  family_id uuid references public.emitra_families(id) on delete set null,
  full_name_en text,
  full_name_hi text,
  mobile text,
  aadhaar_last4 text check (aadhaar_last4 ~ '^[0-9]{4}$'),
  aadhaar_hash text,                          -- salted hash, for lookup only
  profile jsonb not null default '{}'::jsonb, -- standard keys, see extension/lib/profile-keys.js
  sources jsonb not null default '{}'::jsonb, -- key -> {doc_id, doc_name, confidence}
  consent_at timestamptz,
  delete_after date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index emitra_customers_shop_updated_idx on public.emitra_customers (shop_id, updated_at desc);
create index emitra_customers_family_id_idx on public.emitra_customers (family_id);
create index emitra_customers_shop_mobile_idx on public.emitra_customers (shop_id, mobile);
create index emitra_customers_shop_last4_idx on public.emitra_customers (shop_id, aadhaar_last4);
create index emitra_customers_delete_after_idx on public.emitra_customers (delete_after);

create table public.emitra_documents (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  customer_id uuid not null references public.emitra_customers(id) on delete cascade,
  file_name text not null,
  mime_type text,
  size_bytes bigint,
  doc_type text,
  storage_path text not null unique,         -- emitra-docs/{shop_id}/{customer_id}/{id}
  status text not null default 'uploaded' check (status in ('uploaded', 'processing', 'done', 'failed')),
  extracted_text text,                        -- for select-and-copy in the viewer
  extracted jsonb not null default '[]'::jsonb,
  meta jsonb not null default '{}'::jsonb,    -- photo/signature position, source document of a cut-out
  expires_on date,                            -- certificate validity, for reminders later
  delete_after date not null,
  created_at timestamptz not null default now()
);
create index emitra_documents_shop_id_idx on public.emitra_documents (shop_id);
create index emitra_documents_customer_id_idx on public.emitra_documents (customer_id, created_at);
create index emitra_documents_delete_after_idx on public.emitra_documents (delete_after);

-- ---------- templates and history ----------
create table public.emitra_form_templates (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid references public.emitra_shops(id) on delete cascade, -- null = shared library
  host text not null,
  form_fingerprint text not null,
  field_map jsonb not null default '{}'::jsonb,                -- field signature -> profile key
  updated_at timestamptz not null default now(),
  constraint emitra_form_templates_shop_fp_key unique nulls not distinct (shop_id, form_fingerprint)
);
create index emitra_form_templates_fp_idx on public.emitra_form_templates (form_fingerprint);

create table public.emitra_fill_sessions (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  customer_id uuid references public.emitra_customers(id) on delete set null,
  host text not null,
  form_title text,
  url_path text,
  status text not null default 'filled' check (status in ('filled', 'submitted', 'abandoned')),
  fields_filled int not null default 0,       -- counts only, never the values
  steps int not null default 1,
  application_no text,
  service_charge_inr numeric(10,2),
  started_at timestamptz not null default now(),
  submitted_at timestamptz
);
create index emitra_fill_sessions_shop_started_idx on public.emitra_fill_sessions (shop_id, started_at desc);
create index emitra_fill_sessions_customer_id_idx on public.emitra_fill_sessions (customer_id);
create index emitra_fill_sessions_user_id_idx on public.emitra_fill_sessions (user_id);

-- ---------- billing and usage ----------
create table public.emitra_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  plan_id text not null references public.emitra_plans(id),
  price_inr numeric(10,2) not null,           -- copied from the plan when ordered
  credit_inr numeric(10,2) not null,
  razorpay_link_id text unique,
  status text not null default 'created' check (status in ('created', 'paid', 'closed')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index emitra_orders_shop_idx on public.emitra_orders (shop_id, created_at desc);
create index emitra_orders_plan_id_idx on public.emitra_orders (plan_id);

create table public.emitra_ai_usage (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  task text not null check (task in ('read', 'group', 'match')),
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  is_free boolean not null,
  hold_inr numeric(12,4) not null default 0,  -- set aside while the AI works
  cost_inr numeric(12,4) not null default 0,  -- what was charged in the end
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  created_at timestamptz not null default now()
);
create index emitra_ai_usage_shop_idx on public.emitra_ai_usage (shop_id, created_at desc);

create table public.emitra_audit_log (
  id bigint generated always as identity primary key,
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  user_id uuid references auth.users(id) default auth.uid(),
  action text not null,
  target_id uuid,
  at timestamptz not null default now()
);
create index emitra_audit_log_shop_at_idx on public.emitra_audit_log (shop_id, at desc);
create index emitra_audit_log_user_id_idx on public.emitra_audit_log (user_id);

-- ---------- helpers ----------
create or replace function emitra_private.is_shop_member(p_shop uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.emitra_shop_members m where m.shop_id = p_shop and m.user_id = (select auth.uid()));
$$;

create or replace function emitra_private.is_shop_owner(p_shop uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.emitra_shop_members m where m.shop_id = p_shop and m.user_id = (select auth.uid()) and m.role = 'owner');
$$;

revoke all on function emitra_private.is_shop_member(uuid), emitra_private.is_shop_owner(uuid) from public, anon;
grant usage on schema emitra_private to authenticated;
grant execute on function emitra_private.is_shop_member(uuid), emitra_private.is_shop_owner(uuid) to authenticated;

create or replace function emitra_private.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end; $$;

create trigger customers_touch before update on public.emitra_customers for each row execute function emitra_private.touch_updated_at();
create trigger form_templates_touch before update on public.emitra_form_templates for each row execute function emitra_private.touch_updated_at();

-- The signed-in user's shop: made on first sign-in from what they typed at
-- sign-up, returned after that. Only for a verified email.
create or replace function public.emitra_create_my_shop()
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_shop uuid;
  v_name text;
begin
  select m.shop_id into v_shop from public.emitra_shop_members m where m.user_id = v_uid order by m.created_at limit 1;
  if v_shop is not null then return v_shop; end if;
  select left(nullif(trim(u.raw_user_meta_data ->> 'emitra_shop'), ''), 120) into v_name
    from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  if not found then raise exception 'Verify your email first'; end if;
  insert into public.emitra_shops (name, owner_id) values (coalesce(v_name, 'My e-Mitra shop'), v_uid)
    on conflict (owner_id) do nothing returning id into v_shop;
  if v_shop is null then select s.id into v_shop from public.emitra_shops s where s.owner_id = v_uid; end if;
  insert into public.emitra_shop_members (shop_id, user_id, role) values (v_shop, v_uid, 'owner') on conflict do nothing;
  return v_shop;
end; $$;

-- ---------- charging for AI (Edge Functions only) ----------
create or replace function emitra_private.ai_cost(p_in bigint, p_out bigint)
returns numeric language sql stable security definer set search_path = '' as $$
  select round((p_in * inr_per_million_input + p_out * inr_per_million_output) / 1000000, 4) from public.emitra_settings;
$$;

-- Finish an AI call: charge the tokens it used, or give everything back if it failed.
create or replace function public.emitra_ai_finish(p_id uuid, p_in int, p_out int, p_ok boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  u public.emitra_ai_usage;
  v_cost numeric := 0;
begin
  select * into u from public.emitra_ai_usage where id = p_id and status = 'running' for update;
  if not found then return; end if;
  if p_ok and not u.is_free then v_cost := emitra_private.ai_cost(p_in, p_out); end if;
  update public.emitra_ai_usage set status = case when p_ok then 'done' else 'failed' end, cost_inr = v_cost, input_tokens = p_in, output_tokens = p_out where id = p_id;
  update public.emitra_shops set
    balance_inr = balance_inr + u.hold_inr - v_cost,
    free_docs_used = free_docs_used - (case when u.is_free and not p_ok and u.task = 'read' then 1 else 0 end),
    free_extras_used = free_extras_used - (case when u.is_free and not p_ok and u.task <> 'read' then 1 else 0 end)
  where id = u.shop_id;
end; $$;

-- Start an AI call: uses a free scan, or sets the likely cost aside from the
-- balance, so calls running at the same time can't overspend.
-- Returns {id} or {error: 'verify' | 'pay' | 'slow'}.
create or replace function public.emitra_ai_begin(p_user uuid, p_task text, p_in int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.emitra_shops;
  cfg public.emitra_settings;
  v_free boolean;
  v_hold numeric := 0;
  v_id uuid;
  v_stuck uuid;
begin
  if not exists (select 1 from auth.users where id = p_user and email_confirmed_at is not null) then return '{"error":"verify"}'; end if;
  select sh.id into v_id from public.emitra_shops sh join public.emitra_shop_members m on m.shop_id = sh.id
    where m.user_id = p_user order by m.created_at limit 1 for update of sh;
  if not found then return '{"error":"verify"}'; end if;
  -- calls that never finished (server stopped): give their money or free scan back
  for v_stuck in select id from public.emitra_ai_usage where shop_id = v_id and status = 'running' and created_at < now() - interval '10 minutes' loop
    perform public.emitra_ai_finish(v_stuck, 0, 0, false);
  end loop;
  if (select count(*) from public.emitra_ai_usage where shop_id = v_id and status = 'failed' and created_at > now() - interval '1 hour') >= 30 then return '{"error":"slow"}'; end if;
  select * into s from public.emitra_shops where id = v_id;
  select * into cfg from public.emitra_settings;
  v_free := p_in <= cfg.free_max_tokens and case when p_task = 'read' then s.free_docs_used < cfg.free_docs else s.free_extras_used < cfg.free_extras end;
  if not v_free then
    v_hold := emitra_private.ai_cost(p_in, 4000);
    if s.balance_inr < v_hold then return '{"error":"pay"}'; end if;
  end if;
  update public.emitra_shops set
    balance_inr = balance_inr - v_hold,
    free_docs_used = free_docs_used + (case when v_free and p_task = 'read' then 1 else 0 end),
    free_extras_used = free_extras_used + (case when v_free and p_task <> 'read' then 1 else 0 end)
  where id = v_id;
  insert into public.emitra_ai_usage (shop_id, task, is_free, hold_inr) values (v_id, p_task, v_free, v_hold) returning id into v_id;
  return jsonb_build_object('id', v_id);
end; $$;

-- Add a paid order's credit, once however often it is called.
create or replace function public.emitra_order_paid(p_order uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare o public.emitra_orders;
begin
  update public.emitra_orders set status = 'paid', paid_at = now() where id = p_order and status <> 'paid' returning * into o;
  if not found then return false; end if;
  update public.emitra_shops set balance_inr = balance_inr + o.credit_inr where id = o.shop_id;
  return true;
end; $$;

revoke all on function public.emitra_create_my_shop() from public, anon;
grant execute on function public.emitra_create_my_shop() to authenticated;
revoke all on function emitra_private.ai_cost(bigint, bigint), public.emitra_ai_finish(uuid, int, int, boolean), public.emitra_ai_begin(uuid, text, int),
  public.emitra_order_paid(uuid) from public, anon, authenticated;
grant execute on function public.emitra_ai_finish(uuid, int, int, boolean), public.emitra_ai_begin(uuid, text, int),
  public.emitra_order_paid(uuid) to service_role;

-- ---------- row level security ----------
alter table public.emitra_settings enable row level security;
alter table public.emitra_plans enable row level security;
alter table public.emitra_shops enable row level security;
alter table public.emitra_shop_members enable row level security;
alter table public.emitra_families enable row level security;
alter table public.emitra_customers enable row level security;
alter table public.emitra_documents enable row level security;
alter table public.emitra_form_templates enable row level security;
alter table public.emitra_fill_sessions enable row level security;
alter table public.emitra_orders enable row level security;
alter table public.emitra_ai_usage enable row level security;
alter table public.emitra_audit_log enable row level security;

create policy settings_read on public.emitra_settings for select to authenticated using (true);
create policy plans_read on public.emitra_plans for select to authenticated using (true);

create policy shops_read on public.emitra_shops for select to authenticated using ((select emitra_private.is_shop_member(id)));
create policy shops_owner_update on public.emitra_shops for update to authenticated
  using ((select emitra_private.is_shop_owner(id))) with check ((select emitra_private.is_shop_owner(id)));
-- Which columns an owner may change is limited by the grants at the end.

create policy members_read on public.emitra_shop_members for select to authenticated using ((select emitra_private.is_shop_member(shop_id)));
-- members are only added by emitra_create_my_shop: nobody can pull another user into their shop

-- shop data: members read and write; only owners delete customers
create policy families_rw on public.emitra_families for all to authenticated
  using ((select emitra_private.is_shop_member(shop_id))) with check ((select emitra_private.is_shop_member(shop_id)));
create policy customers_read on public.emitra_customers for select to authenticated using ((select emitra_private.is_shop_member(shop_id)));
create policy customers_insert on public.emitra_customers for insert to authenticated with check ((select emitra_private.is_shop_member(shop_id)));
create policy customers_update on public.emitra_customers for update to authenticated
  using ((select emitra_private.is_shop_member(shop_id))) with check ((select emitra_private.is_shop_member(shop_id)));
create policy customers_delete on public.emitra_customers for delete to authenticated using ((select emitra_private.is_shop_owner(shop_id)));
create policy documents_rw on public.emitra_documents for all to authenticated
  using ((select emitra_private.is_shop_member(shop_id))) with check ((select emitra_private.is_shop_member(shop_id)));
create policy templates_read on public.emitra_form_templates for select to authenticated
  using (shop_id is null or (select emitra_private.is_shop_member(shop_id)));
create policy templates_write on public.emitra_form_templates for insert to authenticated with check (shop_id is not null and (select emitra_private.is_shop_member(shop_id)));
create policy templates_update on public.emitra_form_templates for update to authenticated
  using (shop_id is not null and (select emitra_private.is_shop_member(shop_id))) with check (shop_id is not null and (select emitra_private.is_shop_member(shop_id)));
create policy fills_rw on public.emitra_fill_sessions for all to authenticated
  using ((select emitra_private.is_shop_member(shop_id))) with check ((select emitra_private.is_shop_member(shop_id)) and user_id = (select auth.uid()));

create policy orders_read on public.emitra_orders for select to authenticated using ((select emitra_private.is_shop_member(shop_id)));
create policy usage_read on public.emitra_ai_usage for select to authenticated using ((select emitra_private.is_shop_member(shop_id)));
create policy audit_read on public.emitra_audit_log for select to authenticated using ((select emitra_private.is_shop_owner(shop_id)));
create policy audit_insert on public.emitra_audit_log for insert to authenticated
  with check ((select emitra_private.is_shop_member(shop_id)) and user_id = (select auth.uid()));

-- ---------- storage ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('emitra-docs', 'emitra-docs', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'text/plain',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword'])
on conflict (id) do nothing;

create policy emitra_docs_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'emitra-docs' and (select emitra_private.is_shop_member(((storage.foldername(name))[1])::uuid)));
create policy emitra_docs_bucket_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'emitra-docs' and (select emitra_private.is_shop_member(((storage.foldername(name))[1])::uuid)));
create policy emitra_docs_bucket_delete on storage.objects for delete to authenticated
  using (bucket_id = 'emitra-docs' and (select emitra_private.is_shop_member(((storage.foldername(name))[1])::uuid)));

-- ---------- daily clean-up (after deploying the emitra-cleanup function) ----------
-- Enable pg_cron and pg_net in the dashboard, store the project URL and a
-- cron secret in Vault, then schedule:
--
-- select cron.schedule('emitra-retention-cleanup', '30 21 * * *',  -- 03:00 IST
--   $$ select net.http_post(
--        url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/emitra-cleanup',
--        headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'emitra_cron_secret'))
--      ) $$);

-- ---------- table access (new projects no longer grant this by themselves) ----------
revoke all on public.emitra_settings, public.emitra_plans, public.emitra_shops, public.emitra_shop_members, public.emitra_families, public.emitra_customers,
  public.emitra_documents, public.emitra_form_templates, public.emitra_fill_sessions, public.emitra_orders,
  public.emitra_ai_usage, public.emitra_audit_log from anon, authenticated;
grant select on public.emitra_settings, public.emitra_plans, public.emitra_shops, public.emitra_shop_members, public.emitra_orders, public.emitra_ai_usage to authenticated;
grant update (name, doc_retention_days) on public.emitra_shops to authenticated;
grant select, insert, update, delete on public.emitra_families, public.emitra_customers, public.emitra_documents, public.emitra_fill_sessions to authenticated;
grant select, insert, update on public.emitra_form_templates to authenticated;
grant select, insert on public.emitra_audit_log to authenticated;
grant all on public.emitra_settings, public.emitra_plans, public.emitra_shops, public.emitra_shop_members, public.emitra_families, public.emitra_customers,
  public.emitra_documents, public.emitra_form_templates, public.emitra_fill_sessions, public.emitra_orders,
  public.emitra_ai_usage, public.emitra_audit_log to service_role;

commit;

notify pgrst, 'reload schema';
