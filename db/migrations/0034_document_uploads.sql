-- 0034: what the API needs for uploads (ADR 0018, 4.6).
--
-- The browser puts the file straight into the private documents bucket with
-- the person's own Supabase session, under the 0024 storage policies (only
-- owners, approvers and payers of the workspace; never replaced or removed).
-- The API never sees the file. This adds:
--   1. when the API saw the file arrive, so a paper is read only once it is
--      there;
--   2. the person's own version of what was read (rule 27), which 0024 had
--      no place for.

alter table public.documents
  add column uploaded_at timestamptz,
  add column confirmed jsonb check (confirmed is null or jsonb_typeof(confirmed) = 'object'),
  add constraint documents_confirmed_when_checked check (confirmed is null or reviewed_by is not null);

-- The two new columns may change too; everything else stays as 0024 has it.
drop trigger documents_columns on public.documents;
create trigger documents_columns before update or delete on public.documents
  for each row execute function app.allow_only_columns(
    'extraction_status', 'suggestion', 'reviewed_by', 'reviewed_at', 'uploaded_at', 'confirmed');

-- A new paper has not arrived yet and has no confirmed version.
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
  new.created_at := now();
  return new;
end
$$;

-- Arrival is marked once, by the database clock. A paper is read only once
-- it has arrived, and the confirmed version is written only when a person
-- checks it.
create function app.documents_upload_rules() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.uploaded_at is distinct from old.uploaded_at then
    if old.uploaded_at is not null then
      raise exception 'this paper has already arrived' using errcode = 'P0001';
    end if;
    new.uploaded_at := now();
  end if;
  if new.extraction_status <> 'pending' and new.uploaded_at is null then
    raise exception 'a paper is read only once it has arrived' using errcode = 'P0001';
  end if;
  if new.confirmed is distinct from old.confirmed
     and not (old.reviewed_by is null and new.reviewed_by is not null) then
    raise exception 'the confirmed version is written when a person checks the paper'
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.documents_upload_rules() from public;
-- Fires after documents_columns and documents_rules (name order).
create trigger documents_upload_rules before update on public.documents
  for each row execute function app.documents_upload_rules();

grant update (uploaded_at, confirmed) on public.documents to ase_app;

-- Has the file arrived in the bucket, at the size and type the person said?
-- Supabase writes size and mimetype into storage.objects.metadata. Read
-- dynamically, so this also loads where there is no storage schema (tests),
-- and answers false there.
create function app.document_file_arrived(p_document_id uuid) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  d public.documents;
  arrived boolean;
begin
  select * into d from public.documents where id = p_document_id
    and workspace_id = app.current_workspace();
  if not found or to_regclass('storage.objects') is null then
    return false;
  end if;
  execute
    'select exists (select 1 from storage.objects o
       where o.bucket_id = ''documents'' and o.name = $1
         and (o.metadata ->> ''size'')::bigint = $2
         and o.metadata ->> ''mimetype'' = $3)'
    into arrived
    using d.storage_path, d.size_bytes, d.mime;
  return arrived;
end
$$;
revoke all on function app.document_file_arrived(uuid) from public;
grant execute on function app.document_file_arrived(uuid) to ase_app;
