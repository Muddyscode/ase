-- 0002: workspaces, members, agents, and the membership helpers RLS uses.

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  fx_tolerance_bps integer not null default 200 check (fx_tolerance_bps between 0 and 10000),
  -- ADR 0004 A5: at least an hour, default a day, at most 30 days.
  payee_cooling_off_minutes integer not null default 1440
    check (payee_cooling_off_minutes between 60 and 43200),
  created_at timestamptz not null default now()
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'approver')),
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);
create index members_user_idx on public.members (user_id, workspace_id);

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  status text not null default 'active' check (status in ('active', 'paused')),
  -- SHA-256 of the key, in hex. The key itself is shown once and never stored.
  api_key_hash text not null check (api_key_hash ~ '^[0-9a-f]{64}$'),
  key_prefix text not null unique check (key_prefix ~ '^[A-Za-z0-9_]{6,32}$'),
  created_at timestamptz not null default now(),
  -- Lets other tables reference (workspace_id, agent_id) together, so a row
  -- can never point at another workspace's agent.
  unique (workspace_id, id)
);

-- Security definer: they read members without going through members' own
-- policy, which would otherwise call itself.
create function app.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m where m.workspace_id = ws and m.user_id = auth.uid()
  )
$$;

create function app.is_owner(ws uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.workspace_id = ws and m.user_id = auth.uid() and m.role = 'owner'
  )
$$;

revoke all on function app.is_member(uuid), app.is_owner(uuid) from public;
grant execute on function app.is_member(uuid), app.is_owner(uuid) to authenticated;

alter table public.workspaces enable row level security;
alter table public.members enable row level security;
alter table public.agents enable row level security;

create policy workspaces_app on public.workspaces to ase_app
  using (id = app.current_workspace()) with check (id = app.current_workspace());
create policy workspaces_member_read on public.workspaces for select to authenticated
  using (app.is_member(id));

create policy members_app on public.members to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy members_member_read on public.members for select to authenticated
  using (app.is_member(workspace_id));
create policy members_owner_insert on public.members for insert to authenticated
  with check (app.is_owner(workspace_id));

create policy agents_app on public.agents to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy agents_member_read on public.agents for select to authenticated
  using (app.is_member(workspace_id));
create policy agents_owner_update on public.agents for update to authenticated
  using (app.is_owner(workspace_id)) with check (app.is_owner(workspace_id));

-- Agents: only the name and status change; a rotated key is a new agent row
-- in Unit 5 or an explicit decision then.
create trigger agents_guard before update or delete on public.agents
  for each row execute function app.allow_only_columns('name', 'status');
