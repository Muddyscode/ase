-- 0018: what people need to approve, reject and see (ADR 0013).
--
-- Safe to run again: on ase-dev these objects were made once outside the
-- migration runner, so every create here replaces, or skips what exists.

-- 1. Finding a person's workspace from their sign-in user id. Like
--    app.authenticate_agent (0009), this is asked before the API knows the
--    workspace, so it goes round RLS: one user id in, their member rows out,
--    ase_app only.
create or replace function app.member_workspaces(p_user_id uuid)
returns table (workspace_id uuid, role text)
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id, m.role
  from public.members m
  where m.user_id = p_user_id
  order by m.workspace_id
  limit 2
$$;
revoke all on function app.member_workspaces(uuid) from public;
grant execute on function app.member_workspaces(uuid) to ase_app;

-- 2. Held intents past their deadline, across every workspace. The worker
--    then expires each one inside its own workspace, under RLS.
create index if not exists spend_intents_held_created_idx on public.spend_intents (created_at)
  where status = 'awaiting_approval';

create or replace function app.held_intents_due(p_before timestamptz, p_limit integer)
returns table (id uuid, workspace_id uuid)
language sql stable security definer set search_path = ''
as $$
  select i.id, i.workspace_id
  from public.spend_intents i
  where i.status = 'awaiting_approval' and i.created_at < p_before
  order by i.created_at
  limit least(greatest(p_limit, 0), 100)
$$;
revoke all on function app.held_intents_due(timestamptz, integer) from public;
grant execute on function app.held_intents_due(timestamptz, integer) to ase_app;

-- 3. Idempotency for a person's approve and reject: the first answer to a
--    key is kept, and a retry with that key gets the same answer.
--    Append-only, like every record of a decision.
create table if not exists public.member_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  user_id uuid not null,
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  http_status integer not null check (http_status between 200 and 599),
  response jsonb not null check (jsonb_typeof(response) = 'object'),
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id, idempotency_key)
);
drop trigger if exists member_actions_append_only on public.member_actions;
create trigger member_actions_append_only before update or delete on public.member_actions
  for each row execute function app.forbid_change();
alter table public.member_actions enable row level security;
drop policy if exists member_actions_app on public.member_actions;
create policy member_actions_app on public.member_actions to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
revoke all on public.member_actions from anon, authenticated, ase_app;
grant select, insert on public.member_actions to ase_app;
