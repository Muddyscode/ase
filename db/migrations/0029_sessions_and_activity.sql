-- 0029: console sessions and the workspace activity log (ADR 0016 rules 24,
-- 44 to 48; ADR 0017, section 0028, renumbered because the payments desk
-- took 0028).

-- 1. Console sessions. Supabase's own session limits are a paid feature, so
--    the console keeps its own: a session ends 8 hours after it starts, or
--    after 30 minutes with no request. Only the functions below touch it.
create table public.operator_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.operators (user_id),
  -- The console needs the authenticator-app code on top of the email link.
  aal text not null check (aal = 'aal2'),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  end_reason text check (end_reason in ('signed_out', 'idle', 'time_limit')),
  check ((ended_at is null) = (end_reason is null)),
  check (last_seen_at >= started_at),
  check (ended_at is null or ended_at >= started_at)
);
create index operator_sessions_user_idx on public.operator_sessions (user_id, started_at desc);
alter table public.operator_sessions enable row level security;
revoke all on public.operator_sessions from anon, authenticated, ase_app;

create trigger operator_sessions_columns before update or delete on public.operator_sessions
  for each row execute function app.allow_only_columns('last_seen_at', 'ended_at', 'end_reason');

create function app.operator_sessions_end_once() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.ended_at is not null then
    raise exception 'an ended session stays ended' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.operator_sessions_end_once() from public;
create trigger operator_sessions_end_once before update on public.operator_sessions
  for each row execute function app.operator_sessions_end_once();

-- Starts a session for an operator who signed in with both factors.
create function app.start_operator_session(p_user_id uuid, p_aal text) returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  session uuid;
begin
  perform app.require_operator(p_user_id);
  if p_aal is distinct from 'aal2' then
    raise exception 'the console needs the authenticator code too' using errcode = 'P0001';
  end if;
  insert into public.operator_sessions (user_id, aal) values (p_user_id, p_aal)
  returning id into session;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_user_id, 'start_session', session, '{}'::jsonb);
  return session;
end
$$;
revoke all on function app.start_operator_session(uuid, text) from public;
grant execute on function app.start_operator_session(uuid, text) to ase_app;

-- Called on every console request. True keeps the session going and marks
-- it seen. False means it has ended (or was never this person's); the
-- console then signs the person out.
create function app.touch_operator_session(p_session_id uuid, p_user_id uuid,
  p_at timestamptz default now())
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  s public.operator_sessions;
  reason text;
begin
  select * into s from public.operator_sessions
  where id = p_session_id and user_id = p_user_id
  for update;
  if not found or s.ended_at is not null then
    return false;
  end if;
  if not exists (select 1 from public.operators o where o.user_id = p_user_id) then
    reason := 'signed_out';
  elsif p_at >= s.started_at + interval '8 hours' then
    reason := 'time_limit';
  elsif p_at >= s.last_seen_at + interval '30 minutes' then
    reason := 'idle';
  end if;
  if reason is not null then
    update public.operator_sessions set ended_at = greatest(p_at, s.last_seen_at),
      end_reason = reason
    where id = s.id;
    return false;
  end if;
  update public.operator_sessions set last_seen_at = greatest(p_at, s.last_seen_at)
  where id = s.id;
  return true;
end
$$;
revoke all on function app.touch_operator_session(uuid, uuid, timestamptz) from public;
grant execute on function app.touch_operator_session(uuid, uuid, timestamptz) to ase_app;

create function app.end_operator_session(p_session_id uuid, p_user_id uuid) returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  update public.operator_sessions set ended_at = greatest(now(), last_seen_at),
    end_reason = 'signed_out'
  where id = p_session_id and user_id = p_user_id and ended_at is null;
  return found;
end
$$;
revoke all on function app.end_operator_session(uuid, uuid) from public;
grant execute on function app.end_operator_session(uuid, uuid) to ase_app;

-- 2. The activity log. Append-only, one row per thing that happened in a
--    workspace. Triggers write it, so no code path can forget to.
create table public.workspace_events (
  seq bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id),
  actor_kind text not null check (actor_kind in ('user', 'agent', 'system')),
  actor_id uuid,
  action text not null check (action ~ '^[a-z_]{1,40}$'),
  -- What it happened to, such as a person, a key or a file.
  subject_id uuid,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  check ((actor_kind = 'system') = (actor_id is null))
);
create index workspace_events_latest_idx on public.workspace_events (workspace_id, seq desc);
create trigger workspace_events_append_only before update or delete on public.workspace_events
  for each row execute function app.forbid_change();
alter table public.workspace_events enable row level security;
revoke all on public.workspace_events from anon, authenticated, ase_app;
grant select, insert on public.workspace_events to ase_app;
grant select on public.workspace_events to authenticated;
create policy workspace_events_app on public.workspace_events to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy workspace_events_members on public.workspace_events for select to authenticated
  using (app.is_member(workspace_id));

-- Who is acting. The API names the person it acts for with
-- set_config('app.actor_user_id', ...); a person's own session gives
-- auth.uid(). With neither, the database itself acted.
create function app.current_actor() returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(nullif(current_setting('app.actor_user_id', true), '')::uuid, auth.uid())
$$;
revoke all on function app.current_actor() from public;

create function app.log_event(p_workspace_id uuid, p_user_id uuid, p_action text,
  p_subject_id uuid, p_details jsonb)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.workspace_events (workspace_id, actor_kind, actor_id, action, subject_id,
    details)
  values (p_workspace_id, case when p_user_id is null then 'system' else 'user' end, p_user_id,
    p_action, p_subject_id, coalesce(p_details, '{}'::jsonb))
$$;
revoke all on function app.log_event(uuid, uuid, text, uuid, jsonb) from public;

-- Pauses and resumes (rule 24).
create function app.pause_events_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.log_event(new.workspace_id, new.by_user, new.action, null,
    case when new.until is null then '{}'::jsonb else jsonb_build_object('until', new.until) end);
  return null;
end
$$;
revoke all on function app.pause_events_log() from public;
create trigger pause_events_log after insert on public.pause_events
  for each row execute function app.pause_events_log();

-- People joining, changing role or limit, and leaving.
create function app.members_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log_event(new.workspace_id, app.current_actor(), 'add_member', new.user_id,
      jsonb_build_object('role', new.role, 'approval_limit_minor', new.approval_limit_minor));
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role
       or new.approval_limit_minor is distinct from old.approval_limit_minor then
      perform app.log_event(new.workspace_id, app.current_actor(), 'change_member', new.user_id,
        jsonb_build_object('role', new.role, 'approval_limit_minor', new.approval_limit_minor,
          'was_role', old.role, 'was_approval_limit_minor', old.approval_limit_minor));
    end if;
  else
    perform app.log_event(old.workspace_id, app.current_actor(), 'remove_member', old.user_id,
      jsonb_build_object('role', old.role));
  end if;
  return null;
end
$$;
revoke all on function app.members_log() from public;
create trigger members_log after insert or update or delete on public.members
  for each row execute function app.members_log();

-- Invitations sent, accepted and taken back. The email is left out: the
-- log is for the whole team to read.
create function app.invitations_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log_event(new.workspace_id, new.invited_by, 'invite', new.id,
      jsonb_build_object('role', new.role));
  elsif new.accepted_at is not null and old.accepted_at is null then
    perform app.log_event(new.workspace_id, new.accepted_by, 'accept_invitation', new.id,
      jsonb_build_object('role', new.role));
  elsif new.revoked_at is not null and old.revoked_at is null then
    perform app.log_event(new.workspace_id, app.current_actor(), 'revoke_invitation', new.id,
      jsonb_build_object('role', new.role));
  end if;
  return null;
end
$$;
revoke all on function app.invitations_log() from public;
create trigger invitations_log after insert or update on public.invitations
  for each row execute function app.invitations_log();

-- A new version of the approval ladder. The first one, which the database
-- writes with each workspace, is not news.
create function app.approval_ladders_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.version > 1 then
    perform app.log_event(new.workspace_id, new.created_by, 'change_ladder', null,
      jsonb_build_object('version', new.version));
  end if;
  return null;
end
$$;
revoke all on function app.approval_ladders_log() from public;
create trigger approval_ladders_log after insert on public.approval_ladders
  for each row execute function app.approval_ladders_log();

-- Keys made, rotated and revoked. Only the prefix is written, never the hash.
create function app.api_keys_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log_event(new.workspace_id, coalesce(new.created_by, app.current_actor()),
      case when new.rotated_from is null then 'create_key' else 'rotate_key' end, new.id,
      jsonb_build_object('key_prefix', new.key_prefix, 'environment', new.environment,
        'scopes', to_jsonb(new.scopes)));
  elsif new.revoked_at is not null and old.revoked_at is null then
    perform app.log_event(new.workspace_id, app.current_actor(), 'revoke_key', new.id,
      jsonb_build_object('key_prefix', new.key_prefix));
  end if;
  return null;
end
$$;
revoke all on function app.api_keys_log() from public;
create trigger api_keys_log after insert or update on public.api_keys
  for each row execute function app.api_keys_log();

-- Uploads.
create function app.documents_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.log_event(new.workspace_id, new.uploaded_by, 'upload', new.id,
    jsonb_build_object('kind', new.kind, 'file_name', new.file_name));
  return null;
end
$$;
revoke all on function app.documents_log() from public;
create trigger documents_log after insert on public.documents
  for each row execute function app.documents_log();
