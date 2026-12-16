-- 0020: who a workspace is for, its onboarding answers, and pausing
-- (ADR 0016 rules 1 to 4 and 20 to 24; ADR 0017, 0020).

-- 1. Who the workspace is for. `kind` already means live or sandbox (0019),
--    so this is `audience`. Null until onboarding is finished.
alter table public.workspaces
  add column audience text check (audience in ('founder', 'business', 'household')),
  -- The answers from screens 39 to 45: plain answers, never money.
  add column onboarding jsonb not null default '{}'::jsonb
    check (jsonb_typeof(onboarding) = 'object'),
  add column onboarded_at timestamptz;

grant update (audience, onboarding, onboarded_at) on public.workspaces to ase_app;

-- The owner may change the audience until the workspace's first settled live
-- payment (ADR 0016, Q1 a). After that only an operator may, through
-- app.admin_set_audience, which logs it. A set audience is never cleared.
-- The function runs as the table's owner, so the check is on who is running
-- the update, which ase_app cannot pretend to be.
create function app.guard_workspace_audience() returns trigger
language plpgsql set search_path = ''
as $$
declare
  owner_role name;
begin
  if new.audience is not distinct from old.audience or old.audience is null then
    return new;
  end if;
  if new.audience is null then
    raise exception 'a workspace audience is never cleared' using errcode = '23514';
  end if;
  select r.rolname into owner_role
  from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid = c.relowner
  where c.oid = 'public.workspaces'::regclass;
  if current_user = owner_role then
    return new;
  end if;
  if old.kind = 'live' and exists (
    select 1 from public.spend_intents i
    where i.workspace_id = old.id and i.status = 'settled'
  ) then
    raise exception 'the audience is fixed after the first settled live payment'
      using errcode = '23514';
  end if;
  return new;
end
$$;

create trigger workspaces_audience_guard before update of audience on public.workspaces
  for each row execute function app.guard_workspace_audience();

-- The console's way to change a fixed audience. Logged to admin_actions.
create function app.admin_set_audience(p_operator_id uuid, p_workspace_id uuid,
  p_audience text, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  before_audience text;
begin
  perform app.require_operator(p_operator_id);
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  select w.audience into before_audience from public.workspaces w
  where w.id = p_workspace_id for update;
  if not found then
    raise exception 'no such workspace' using errcode = 'P0002';
  end if;
  update public.workspaces set audience = p_audience where id = p_workspace_id;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator_id, 'set_audience', p_workspace_id,
          jsonb_build_object('from', before_audience, 'to', p_audience,
                             'reason', btrim(p_reason)));
end
$$;
revoke all on function app.admin_set_audience(uuid, uuid, text, text) from public;
grant execute on function app.admin_set_audience(uuid, uuid, text, text) to ase_app;

-- 2. Pausing (rules 20 to 24). Append-only: the newest event says whether the
--    workspace is paused. `until` null on a pause means until someone resumes.
create table public.pause_events (
  seq bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id),
  action text not null check (action in ('pause', 'resume')),
  until timestamptz,
  by_user uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  check (action = 'pause' or until is null),
  check (until is null or until > created_at)
);
create index pause_events_latest_idx on public.pause_events (workspace_id, seq desc);
create trigger pause_events_append_only before update or delete on public.pause_events
  for each row execute function app.forbid_change();
alter table public.pause_events enable row level security;
create policy pause_events_app on public.pause_events to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
revoke all on public.pause_events from anon, authenticated, ase_app;
grant select, insert on public.pause_events to ase_app;

-- Whether the workspace is paused at p_at, and until when (null: until resumed).
-- Runs as the caller, so RLS keeps ase_app to its own workspace.
create function app.pause_state(p_workspace_id uuid, p_at timestamptz default now())
returns table (paused boolean, paused_until timestamptz, paused_since timestamptz)
language sql stable set search_path = ''
as $$
  select
    coalesce(e.action = 'pause' and (e.until is null or e.until > p_at), false),
    case when e.action = 'pause' and (e.until is null or e.until > p_at) then e.until end,
    case when e.action = 'pause' and (e.until is null or e.until > p_at) then e.created_at end
  from (select 1) as one
  left join lateral (
    select p.action, p.until, p.created_at from public.pause_events p
    where p.workspace_id = p_workspace_id and p.created_at <= p_at
    order by p.seq desc
    limit 1
  ) e on true
$$;
revoke all on function app.pause_state(uuid, timestamptz) from public;
grant execute on function app.pause_state(uuid, timestamptz) to ase_app;
