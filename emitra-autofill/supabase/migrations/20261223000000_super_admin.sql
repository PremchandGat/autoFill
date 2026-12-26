-- Super admin portal: who may use it, the AI settings, what each AI call really
-- costs, and balance added by hand. Everything here is reached only through the
-- emitra-admin server function (service role); shops can't read any of it.
--
-- Make someone a super admin (they need an account with a verified email):
--   insert into public.emitra_admins (user_id) select id from auth.users where email = 'name@example.com';

begin;

create table public.emitra_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

-- One row. The API keys are in Vault as emitra_ai_key_<provider>.
create table public.emitra_ai_config (
  id boolean primary key default true check (id),
  provider text not null default 'claude' check (provider in ('claude', 'openai', 'gemini', 'deepseek')),
  model text not null default 'claude-opus-5-6' check (length(model) between 1 and 100),
  usd_per_million_input numeric not null default 4 check (usd_per_million_input between 0 and 10000),    -- what the provider charges us
  usd_per_million_output numeric not null default 20 check (usd_per_million_output between 0 and 10000),
  inr_per_usd numeric not null default 92 check (inr_per_usd between 1 and 1000),
  updated_at timestamptz not null default now()
);
insert into public.emitra_ai_config default values;

alter table public.emitra_settings
  add check (free_docs between 0 and 100000),
  add check (inr_per_million_input between 0 and 1000000),
  add check (inr_per_million_output between 0 and 1000000);

alter table public.emitra_ai_usage
  add column model text,
  add column spend_inr numeric(12,4) not null default 0,  -- what the call cost us (cost_inr is what the shop paid)
  add column error text;
create index emitra_ai_usage_created_idx on public.emitra_ai_usage (created_at desc);

alter table public.emitra_orders
  alter column plan_id drop not null,
  add column source text not null default 'razorpay' check (source in ('razorpay', 'manual')),
  add column note text check (length(note) <= 300),
  add column added_by uuid references auth.users(id) on delete set null;
create index emitra_orders_added_by_idx on public.emitra_orders (added_by);

-- Finish an AI call. A failed one costs the shop nothing, but its tokens still count as our cost.
drop function public.emitra_ai_finish(uuid, int, int, boolean);
create function public.emitra_ai_finish(p_id uuid, p_in int, p_out int, p_ok boolean, p_model text default null, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  u public.emitra_ai_usage;
  v_cost numeric := 0;
  v_spend numeric;
begin
  select * into u from public.emitra_ai_usage where id = p_id and status = 'running' for update;
  if not found then return; end if;
  if p_ok and not u.is_free then v_cost := emitra_private.ai_cost(p_in, p_out); end if;
  select round((p_in * c.usd_per_million_input + p_out * c.usd_per_million_output) / 1000000 * c.inr_per_usd, 4) into v_spend from public.emitra_ai_config c;
  update public.emitra_ai_usage set status = case when p_ok then 'done' else 'failed' end, cost_inr = v_cost, spend_inr = v_spend,
    input_tokens = p_in, output_tokens = p_out, model = p_model, error = left(p_error, 300) where id = p_id;
  update public.emitra_shops set
    balance_inr = balance_inr + u.hold_inr - v_cost,
    free_docs_used = free_docs_used - (case when u.is_free and not p_ok and u.task = 'read' then 1 else 0 end),
    free_extras_used = free_extras_used - (case when u.is_free and not p_ok and u.task <> 'read' then 1 else 0 end)
  where id = u.shop_id;
end; $$;

-- The AI in use, with its key, for the emitra-ai function.
create function public.emitra_ai_in_use()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('provider', c.provider, 'model', c.model,
    'key', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'emitra_ai_key_' || c.provider))
  from public.emitra_ai_config c;
$$;

-- ---------- portal ----------
-- Settings as the portal shows them: only the last 4 letters of each saved key.
create function public.emitra_admin_settings()
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(c) - 'id' || (select to_jsonb(s) - 'id' from public.emitra_settings s)
    || jsonb_build_object(
      'keys', (select coalesce(jsonb_object_agg(replace(d.name, 'emitra_ai_key_', ''), right(d.decrypted_secret, 4)), '{}') from vault.decrypted_secrets d where d.name like 'emitra\_ai\_key\_%'),
      'plans', (select coalesce(jsonb_agg(p order by p.price_inr), '[]') from public.emitra_plans p where p.active))
  from public.emitra_ai_config c;
$$;

create function public.emitra_admin_save_settings(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text := 'emitra_ai_key_' || (p ->> 'provider');
  v_id uuid;
begin
  update public.emitra_ai_config set provider = p ->> 'provider', model = trim(p ->> 'model'),
    usd_per_million_input = (p ->> 'usd_per_million_input')::numeric, usd_per_million_output = (p ->> 'usd_per_million_output')::numeric,
    inr_per_usd = (p ->> 'inr_per_usd')::numeric, updated_at = now() where id;
  update public.emitra_settings set free_docs = (p ->> 'free_docs')::int,
    inr_per_million_input = (p ->> 'inr_per_million_input')::numeric, inr_per_million_output = (p ->> 'inr_per_million_output')::numeric where id;
  if coalesce(trim(p ->> 'key'), '') <> '' then
    select s.id into v_id from vault.secrets s where s.name = v_name;
    if v_id is null then perform vault.create_secret(trim(p ->> 'key'), v_name);
    else perform vault.update_secret(v_id, trim(p ->> 'key')); end if;
  end if;
end; $$;

-- Add (or with a minus, take back) balance by hand. The portal makes the order
-- id, so pressing the button twice adds it once. Returns the new balance.
create function public.emitra_admin_add_balance(p_order uuid, p_shop uuid, p_plan text, p_paid numeric, p_credit numeric, p_note text, p_admin uuid)
returns numeric language plpgsql security definer set search_path = '' as $$
declare v_balance numeric;
begin
  if p_credit is null or p_credit = 0 or abs(p_credit) > 100000 or p_paid is null or abs(p_paid) > 100000 then
    raise exception 'Type an amount between 1 and 1,00,000.';
  end if;
  insert into public.emitra_orders (id, shop_id, plan_id, price_inr, credit_inr, status, paid_at, source, note, added_by)
    values (p_order, p_shop, nullif(p_plan, ''), p_paid, p_credit, 'paid', now(), 'manual', nullif(trim(p_note), ''), p_admin)
    on conflict (id) do nothing;
  if found then
    update public.emitra_shops set balance_inr = balance_inr + p_credit where id = p_shop and (p_credit > 0 or balance_inr + p_credit >= 0);
    if not found then raise exception 'The shop does not have that much balance.'; end if;
  end if;
  select balance_inr into v_balance from public.emitra_shops where id = p_shop;
  return v_balance;
end; $$;

-- ponytail: every shop in one answer; page it when there are more than a few hundred.
create function public.emitra_admin_overview(p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  with u as materialized (select * from public.emitra_ai_usage where created_at >= p_from and created_at < p_to and status <> 'running'),
  o as materialized (select * from public.emitra_orders where status = 'paid' and paid_at >= p_from and paid_at < p_to)
  select jsonb_build_object(
    'totals', (select jsonb_build_object('spend', coalesce(sum(spend_inr), 0), 'free_spend', coalesce(sum(spend_inr) filter (where is_free), 0), 'charged', coalesce(sum(cost_inr), 0),
        'documents', count(*) filter (where task = 'read' and status = 'done'), 'calls', count(*), 'failed', count(*) filter (where status = 'failed'),
        'tokens_in', coalesce(sum(input_tokens), 0), 'tokens_out', coalesce(sum(output_tokens), 0),
        'received', (select coalesce(sum(price_inr), 0) from o), 'balances', (select coalesce(sum(balance_inr), 0) from public.emitra_shops)) from u),
    'days', (select coalesce(jsonb_agg(d order by d.day), '[]') from (select (created_at at time zone 'Asia/Kolkata')::date as day, sum(spend_inr) as spend, sum(cost_inr) as charged,
        count(*) filter (where task = 'read' and status = 'done') as documents from u group by 1) d),
    'models', (select coalesce(jsonb_agg(m order by m.spend desc), '[]') from (select coalesce(model, 'not recorded') as model, count(*) as calls, sum(input_tokens) as tokens_in,
        sum(output_tokens) as tokens_out, sum(spend_inr) as spend from u group by 1) m),
    'shops', (select coalesce(jsonb_agg(x order by x.spend desc, x.joined desc), '[]') from (
        select s.id, s.name, a.email, s.created_at as joined, s.balance_inr as balance, s.free_docs_used,
          coalesce(uu.documents, 0) as documents, coalesce(uu.spend, 0) as spend, coalesce(uu.charged, 0) as charged,
          coalesce((select sum(o.price_inr) from o where o.shop_id = s.id), 0) as received,
          (select count(*) from public.emitra_fill_sessions f where f.shop_id = s.id and f.started_at >= p_from and f.started_at < p_to) as forms,
          (select max(l.created_at) from public.emitra_ai_usage l where l.shop_id = s.id) as last_scan
        from public.emitra_shops s join auth.users a on a.id = s.owner_id
        left join (select shop_id, count(*) filter (where task = 'read' and status = 'done') as documents, sum(spend_inr) as spend, sum(cost_inr) as charged from u group by 1) uu on uu.shop_id = s.id) x),
    'waiting', (select coalesce(jsonb_agg(w order by w.joined desc), '[]') from (select a.email, a.raw_user_meta_data ->> 'emitra_shop' as name, a.created_at as joined from auth.users a
        where a.raw_user_meta_data ? 'emitra_shop' and not exists (select 1 from public.emitra_shops s where s.owner_id = a.id) order by a.created_at desc limit 100) w),
    'errors', (select coalesce(jsonb_agg(e order by e.at desc), '[]') from (select u.created_at as at, s.name as shop, u.model, u.error from u join public.emitra_shops s on s.id = u.shop_id
        where u.status = 'failed' and u.error is not null order by u.created_at desc limit 10) e));
$$;

create function public.emitra_admin_shop(p_shop uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'orders', (select coalesce(jsonb_agg(x order by x.paid_at desc), '[]') from (select o.paid_at, o.price_inr, o.credit_inr, o.source, o.note, p.name as plan, a.email as added_by
        from public.emitra_orders o left join public.emitra_plans p on p.id = o.plan_id left join auth.users a on a.id = o.added_by
        where o.shop_id = p_shop and o.status = 'paid' order by o.paid_at desc limit 50) x),
    'usage', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]') from (select created_at, task, status, is_free, input_tokens, output_tokens, cost_inr, spend_inr, model, error
        from public.emitra_ai_usage where shop_id = p_shop order by created_at desc limit 50) x));
$$;

-- ---------- access ----------
alter table public.emitra_admins enable row level security;     -- no policies: server functions only
alter table public.emitra_ai_config enable row level security;
revoke all on public.emitra_admins, public.emitra_ai_config from anon, authenticated;
grant all on public.emitra_admins, public.emitra_ai_config to service_role;

-- Shops still see their own orders and usage, but not our cost, notes or errors.
revoke select on public.emitra_orders, public.emitra_ai_usage from authenticated;
grant select (id, shop_id, plan_id, price_inr, credit_inr, status, created_at, paid_at) on public.emitra_orders to authenticated;
grant select (id, shop_id, task, status, is_free, cost_inr, input_tokens, output_tokens, created_at) on public.emitra_ai_usage to authenticated;

revoke all on function public.emitra_ai_finish(uuid, int, int, boolean, text, text), public.emitra_ai_in_use(), public.emitra_admin_settings(), public.emitra_admin_save_settings(jsonb),
  public.emitra_admin_add_balance(uuid, uuid, text, numeric, numeric, text, uuid), public.emitra_admin_overview(timestamptz, timestamptz), public.emitra_admin_shop(uuid) from public, anon, authenticated;
grant execute on function public.emitra_ai_finish(uuid, int, int, boolean, text, text), public.emitra_ai_in_use(), public.emitra_admin_settings(), public.emitra_admin_save_settings(jsonb),
  public.emitra_admin_add_balance(uuid, uuid, text, numeric, numeric, text, uuid), public.emitra_admin_overview(timestamptz, timestamptz), public.emitra_admin_shop(uuid) to service_role;

commit;

notify pgrst, 'reload schema';
