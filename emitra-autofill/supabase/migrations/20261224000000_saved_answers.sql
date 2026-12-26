-- Every AI answer is kept for a while, so that the same file or the same form is
-- not read and charged again after a refresh, a closed panel or a failed save.
-- Written and read by the emitra-ai function only; Aadhaar numbers are masked there.
create table public.emitra_ai_answers (
  shop_id uuid not null references public.emitra_shops(id) on delete cascade,
  id text not null,                           -- sha-256 of what was asked: instructions and file
  task text not null,
  answer jsonb not null,
  delete_after date not null,
  created_at timestamptz not null default now(),
  primary key (shop_id, id)
);
create index emitra_ai_answers_delete_after_idx on public.emitra_ai_answers (delete_after);
alter table public.emitra_ai_answers enable row level security; -- no policy: shops can't open it directly
revoke all on public.emitra_ai_answers from public, anon, authenticated;
grant all on public.emitra_ai_answers to service_role;

-- The shop's saved answer, or null.
create or replace function public.emitra_ai_saved(p_user uuid, p_id text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select a.answer from public.emitra_ai_answers a
  where a.id = p_id and a.delete_after >= current_date
    and a.shop_id = (select m.shop_id from public.emitra_shop_members m where m.user_id = p_user order by m.created_at limit 1);
$$;

-- Documents: 7 days (a saved customer's documents keep their own copy). Form fields: 90 days.
create or replace function public.emitra_ai_save(p_user uuid, p_id text, p_task text, p_answer jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.emitra_ai_answers where delete_after < current_date;
  insert into public.emitra_ai_answers (shop_id, id, task, answer, delete_after)
    select m.shop_id, p_id, p_task, p_answer, current_date + case when p_task = 'match' then 90 else 7 end
    from public.emitra_shop_members m where m.user_id = p_user order by m.created_at limit 1
  on conflict (shop_id, id) do update set answer = excluded.answer, delete_after = excluded.delete_after, created_at = now();
end; $$;

-- Deleting a document (or its customer) deletes the saved answer about it too.
create or replace function emitra_private.forget_answer()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.emitra_ai_answers where shop_id = old.shop_id and id = old.meta->>'answer_id';
  return null;
end; $$;
create trigger emitra_documents_forget_answer after delete on public.emitra_documents
  for each row when (old.meta ? 'answer_id') execute function emitra_private.forget_answer();

revoke all on function public.emitra_ai_saved(uuid, text), public.emitra_ai_save(uuid, text, text, jsonb), emitra_private.forget_answer() from public, anon, authenticated;
grant execute on function public.emitra_ai_saved(uuid, text), public.emitra_ai_save(uuid, text, text, jsonb) to service_role;
