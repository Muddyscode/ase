-- 0001: roles, the app schema and shared trigger functions (ADR 0005).
--
-- Supabase provides the roles anon, authenticated and service_role, and the
-- auth schema with auth.users and auth.uid(). This file adds ase_app: the
-- role the API and worker use. It has no BYPASSRLS, so every query it makes
-- is filtered by the workspace set for the transaction.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ase_app') then
    create role ase_app nologin;
  end if;
end
$$;

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, ase_app;

-- The workspace the API set for this transaction with
--   set local app.workspace_id = '<uuid>';
-- Null when nothing is set, so a forgotten workspace sees no rows.
create function app.current_workspace() returns uuid
language sql stable
as $$
  select nullif(current_setting('app.workspace_id', true), '')::uuid
$$;

-- Refuse every update and delete. For tables that are append-only.
create function app.forbid_change() returns trigger
language plpgsql
as $$
begin
  raise exception '% on % is not allowed: the table is append-only', tg_op, tg_table_name
    using errcode = 'P0001';
end
$$;

-- Refuse deletes, and updates that change any column not named in the
-- trigger's arguments.
create function app.allow_only_columns() returns trigger
language plpgsql
as $$
declare
  allowed text[] := tg_argv;
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on % is not allowed', tg_table_name using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise exception 'on %, only % may change', tg_table_name, array_to_string(allowed, ', ')
      using errcode = 'P0001';
  end if;
  return new;
end
$$;

revoke all on all functions in schema app from public;
grant execute on function app.current_workspace() to authenticated, ase_app;
