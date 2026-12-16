-- 0024: uploads (ADR 0016 rules 25 to 29; ADR 0017, 0024). A person uploads
-- a paper to the workspace's private folder; the API records it here; what
-- Claude reads from it is only a suggestion until a person checks it.

-- 1. The papers.
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  kind text not null
    check (kind in ('invoice', 'receipt', 'payee_list', 'bank_statement', 'business_paper')),
  -- The name the person's file had, shown in lists.
  file_name text not null check (char_length(btrim(file_name)) between 1 and 255),
  mime text not null check (mime in ('application/pdf', 'image/png', 'image/jpeg', 'text/csv')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null unique,
  uploaded_by uuid not null references auth.users (id),
  extraction_status text not null default 'pending'
    check (extraction_status in ('pending', 'done', 'failed', 'skipped_cap')),
  suggestion jsonb,
  reviewed_by uuid references auth.users (id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  -- The file lives at {workspace_id}/{id} in the documents bucket.
  check (storage_path = workspace_id::text || '/' || id::text),
  -- A payee list is a CSV; a CSV is a payee list or a bank statement.
  check ((kind = 'payee_list') <= (mime = 'text/csv')),
  check ((mime = 'text/csv') <= (kind in ('payee_list', 'bank_statement'))),
  check (suggestion is null or extraction_status = 'done'),
  check (suggestion is null or jsonb_typeof(suggestion) = 'object'),
  check ((reviewed_by is null) = (reviewed_at is null)),
  check (reviewed_by is null or extraction_status <> 'pending')
);
create index documents_ws_idx on public.documents (workspace_id, created_at desc);
-- Not unique: the same file twice is allowed, the app warns.
create index documents_ws_sha_idx on public.documents (workspace_id, sha256);

-- Who may put papers into a workspace: owners, approvers and payers.
create function app.can_upload(p_workspace_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.workspace_id = p_workspace_id and m.user_id = p_user_id
      and m.role in ('owner', 'approver', 'payer')
  )
$$;
revoke all on function app.can_upload(uuid, uuid) from public;

-- A new paper always starts unread and unchecked.
create function app.documents_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.can_upload(new.workspace_id, new.uploaded_by) then
    raise exception 'only an owner, approver or payer of the workspace can upload'
      using errcode = 'P0001';
  end if;
  new.extraction_status := 'pending';
  new.suggestion := null;
  new.reviewed_by := null;
  new.reviewed_at := null;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.documents_before_insert() from public;
create trigger documents_before_insert before insert on public.documents
  for each row execute function app.documents_before_insert();

create trigger documents_columns before update or delete on public.documents
  for each row execute function app.allow_only_columns(
    'extraction_status', 'suggestion', 'reviewed_by', 'reviewed_at');

-- Reading moves pending to done, failed or skipped_cap. A failed or skipped
-- read can be tried again (back to pending); a done read is final, and only
-- a done read carries a suggestion. A person checks a paper once.
create function app.documents_before_update() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.extraction_status is distinct from old.extraction_status and not (
    (old.extraction_status = 'pending' and new.extraction_status in ('done', 'failed', 'skipped_cap'))
    or (old.extraction_status in ('failed', 'skipped_cap') and new.extraction_status = 'pending')
  ) then
    raise exception 'a paper cannot go from % to %', old.extraction_status, new.extraction_status
      using errcode = 'P0001';
  end if;
  if new.suggestion is distinct from old.suggestion
     and not (old.extraction_status = 'pending' and new.extraction_status = 'done') then
    raise exception 'a suggestion is written only when the read finishes' using errcode = 'P0001';
  end if;
  if new.reviewed_by is distinct from old.reviewed_by
     or new.reviewed_at is distinct from old.reviewed_at then
    if old.reviewed_by is not null then
      raise exception 'this paper was already checked' using errcode = 'P0001';
    end if;
    if not app.can_upload(new.workspace_id, new.reviewed_by) then
      raise exception 'only an owner, approver or payer of the workspace can check a paper'
        using errcode = 'P0001';
    end if;
    new.reviewed_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.documents_before_update() from public;
-- Runs after documents_columns (triggers fire in name order).
create trigger documents_rules before update on public.documents
  for each row execute function app.documents_before_update();

alter table public.documents enable row level security;
revoke all on public.documents from anon, authenticated, ase_app;
create policy documents_app on public.documents to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy documents_member_read on public.documents for select to authenticated
  using (app.is_member(workspace_id));
grant select, insert on public.documents to ase_app;
grant update (extraction_status, suggestion, reviewed_by, reviewed_at) on public.documents
  to ase_app;
grant select on public.documents to authenticated;
grant execute on function app.can_upload(uuid, uuid) to ase_app;

-- 2. Reading a paper is a Claude call too, and counts toward the cap.
alter table public.claude_calls add column purpose text not null default 'intent_check'
  check (purpose in ('intent_check', 'document_read'));

create function app.record_claude_call(p_workspace_id uuid, p_model text, p_input integer,
  p_output integer, p_cost bigint, p_ok boolean, p_purpose text) returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.claude_calls (workspace_id, model, input_tokens, output_tokens,
    cost_micro_usd, ok, purpose)
  values (p_workspace_id, left(p_model, 100), greatest(p_input, 0), greatest(p_output, 0),
    greatest(p_cost, 0), p_ok, p_purpose)
$$;
revoke all on function app.record_claude_call(uuid, text, integer, integer, bigint, boolean, text)
  from public;
grant execute on function app.record_claude_call(uuid, text, integer, integer, bigint, boolean, text)
  to ase_app;

-- What counts toward the monthly cap: every sandbox call, and every paper
-- read in any workspace. Live payment checks never count (rule 15).
create function app.claude_cap_spent(p_month_start timestamptz) returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(c.cost_micro_usd), 0)::bigint
  from public.claude_calls c
  join public.workspaces w on w.id = c.workspace_id
  where c.created_at >= p_month_start
    and (w.kind = 'sandbox' or c.purpose = 'document_read')
$$;
revoke all on function app.claude_cap_spent(timestamptz) from public;

-- Payment checks: live workspaces always; sandboxes while checks are on and
-- the cap is not reached. Same as 0019, now counting paper reads too.
create or replace function app.claude_allowed(p_workspace_id uuid, p_month_start timestamptz)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when coalesce((select w.kind from public.workspaces w where w.id = p_workspace_id), 'live')
         = 'live' then true
    else (select s.claude_checks_enabled from public.platform_settings s)
      and app.claude_cap_spent(p_month_start)
          < (select s.claude_monthly_limit_micro_usd from public.platform_settings s)
  end
$$;

-- Paper reads, in any workspace: while checks are on and the cap is not
-- reached (rule 28). Otherwise people type the details in.
create function app.document_read_allowed(p_month_start timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select s.claude_checks_enabled from public.platform_settings s)
    and app.claude_cap_spent(p_month_start)
        < (select s.claude_monthly_limit_micro_usd from public.platform_settings s)
$$;
revoke all on function app.document_read_allowed(timestamptz) from public;
grant execute on function app.document_read_allowed(timestamptz) to ase_app;

-- 3. The private bucket and who may use it (rule 26; ADR 0017 Q3 a). Files
--    are never replaced or removed by people: there is no update or delete
--    policy. Only on Supabase, where the storage schema exists.
create function app.storage_workspace(p_name text) returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(p_name, '/', 1)::uuid
  end
$$;
revoke all on function app.storage_workspace(text) from public;
grant execute on function app.storage_workspace(text) to authenticated, ase_app;

create function app.storage_can_read(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.is_member(app.storage_workspace(p_name)), false)
$$;
create function app.storage_can_upload(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.can_upload(app.storage_workspace(p_name), auth.uid()), false)
$$;
revoke all on function app.storage_can_read(text), app.storage_can_upload(text) from public;
grant execute on function app.storage_can_read(text), app.storage_can_upload(text)
  to authenticated;

do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'no storage schema here: the documents bucket is made on Supabase only';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('documents', 'documents', false, 10485760,
    array['application/pdf', 'image/png', 'image/jpeg', 'text/csv'])
  on conflict (id) do nothing;
  execute $p$
    create policy documents_member_read on storage.objects for select to authenticated
      using (bucket_id = 'documents' and app.storage_can_read(name))
  $p$;
  execute $p$
    create policy documents_member_upload on storage.objects for insert to authenticated
      with check (bucket_id = 'documents' and app.storage_can_upload(name))
  $p$;
end
$$;
