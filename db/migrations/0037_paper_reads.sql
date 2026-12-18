-- 0037: reading uploaded papers with Claude, in the worker (ADR 0016 rules
-- 27 and 28; ADR 0018, 4.11).
--
-- A paper is read once its file has arrived (0034). The worker serves every
-- workspace, so it claims papers here, leased so a worker that dies is
-- replaced, and tries a paper at most three times. What Claude reads stays a
-- suggestion until a person checks it (0024, 0034).

alter table public.documents
  add column read_attempts integer not null default 0 check (read_attempts between 0 and 3),
  add column read_leased_until timestamptz;

-- The two new columns may change too; everything else stays as 0034 has it.
drop trigger documents_columns on public.documents;
create trigger documents_columns before update or delete on public.documents
  for each row execute function app.allow_only_columns(
    'extraction_status', 'suggestion', 'reviewed_by', 'reviewed_at', 'uploaded_at', 'confirmed',
    'read_attempts', 'read_leased_until');

-- A new paper has not been tried. Same as 0034, plus the two columns.
create or replace function app.documents_before_insert() returns trigger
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
  new.uploaded_at := null;
  new.confirmed := null;
  new.read_attempts := 0;
  new.read_leased_until := null;
  new.created_at := now();
  return new;
end
$$;

-- A read that finishes, one way or another, drops its lease; a paper put
-- back to pending (0024 allows it after failed or skipped_cap) starts its
-- three tries again.
create function app.documents_read_rules() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.extraction_status <> 'pending' then
    new.read_leased_until := null;
  elsif old.extraction_status <> 'pending' then
    new.read_attempts := 0;
    new.read_leased_until := null;
  end if;
  return new;
end
$$;
revoke all on function app.documents_read_rules() from public;
-- Fires after documents_columns, documents_rules and documents_upload_rules
-- (name order).
create trigger documents_v_read_rules before update on public.documents
  for each row execute function app.documents_read_rules();

-- People never change the read columns themselves.
revoke update (read_attempts, read_leased_until) on public.documents from ase_app;

create index documents_to_read_idx on public.documents (uploaded_at)
  where extraction_status = 'pending' and uploaded_at is not null;

-- 1. Claim papers to read: arrived, unread, not leased, fewer than three
-- tries. Each claim counts as a try.
create function app.claim_paper_reads(p_limit integer, p_lease_ms integer, p_now timestamptz)
returns table (id uuid, workspace_id uuid, kind text, mime text, size_bytes integer,
  sha256 text, storage_path text, attempts integer)
language sql security definer set search_path = ''
as $$
  with due as (
    select d.id from public.documents d
    where d.extraction_status = 'pending'
      and d.uploaded_at is not null
      and d.read_attempts < 3
      and (d.read_leased_until is null or d.read_leased_until <= p_now)
    order by d.uploaded_at, d.id
    limit least(greatest(p_limit, 1), 10)
    for update of d skip locked
  )
  update public.documents d
    set read_leased_until = p_now + p_lease_ms * interval '1 millisecond',
        read_attempts = d.read_attempts + 1
  from due
  where d.id = due.id
  returning d.id, d.workspace_id, d.kind, d.mime, d.size_bytes, d.sha256, d.storage_path,
    d.read_attempts
$$;
revoke all on function app.claim_paper_reads(integer, integer, timestamptz) from public;
grant execute on function app.claim_paper_reads(integer, integer, timestamptz) to ase_app;

-- 2. How a read ends.
--   done: the suggestion is written (0024 keeps it final);
--   failed: the paper can't be read (the people type the details in);
--   skipped_cap: the monthly cap or the switch stopped it (rule 28);
--   retry: something passing went wrong; try again after p_retry_at, unless
--     this was the third try, which ends as failed.
create function app.paper_read_finished(p_id uuid, p_outcome text, p_suggestion jsonb,
  p_retry_at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d public.documents;
begin
  if p_outcome not in ('done', 'failed', 'skipped_cap', 'retry') then
    raise exception 'unknown read outcome %', p_outcome using errcode = 'P0001';
  end if;
  select * into d from public.documents x where x.id = p_id for update;
  if not found or d.extraction_status <> 'pending' then
    return;
  end if;
  if p_outcome = 'done' then
    update public.documents set extraction_status = 'done', suggestion = p_suggestion
    where id = p_id;
  elsif p_outcome = 'retry' and d.read_attempts < 3 then
    update public.documents set read_leased_until = p_retry_at where id = p_id;
  elsif p_outcome = 'skipped_cap' then
    update public.documents set extraction_status = 'skipped_cap' where id = p_id;
  else
    update public.documents set extraction_status = 'failed' where id = p_id;
  end if;
end
$$;
revoke all on function app.paper_read_finished(uuid, text, jsonb, timestamptz) from public;
grant execute on function app.paper_read_finished(uuid, text, jsonb, timestamptz) to ase_app;

-- 3. Is a paper waiting to be read? For the worker heartbeat's guard
-- (db/ops/worker-tick.sql).
create function app.paper_reads_due(p_now timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.documents d
                 where d.extraction_status = 'pending'
                   and d.uploaded_at is not null
                   and d.read_attempts < 3
                   and (d.read_leased_until is null or d.read_leased_until <= p_now))
$$;
revoke all on function app.paper_reads_due(timestamptz) from public;
grant execute on function app.paper_reads_due(timestamptz) to ase_app;
