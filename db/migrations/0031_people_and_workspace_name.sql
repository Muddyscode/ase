-- 0031: who a person is, for /v1/me, the members list and the activity log
-- (ADR 0018, 4.2 and 4.3), and the owner renaming the workspace.
--
-- Names and emails live in Supabase's auth.users, which ase_app cannot read.
-- These functions read only what each answer needs, and only for people the
-- caller may see: the person themself, or the members of the workspace the
-- transaction is in (app.current_workspace()).

-- 1. Every workspace a person is in, with its name, their role and limit.
--    app.member_workspaces stops at two rows (it only tells sign-in whether
--    a workspace must be named); /v1/me needs them all.
create function app.person_memberships(p_user_id uuid)
returns table (workspace_id uuid, workspace_name text, role text,
  approval_limit_minor bigint)
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id, w.name, m.role, m.approval_limit_minor
  from public.members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = p_user_id
  order by w.created_at, w.id
  limit 200
$$;
revoke all on function app.person_memberships(uuid) from public;
grant execute on function app.person_memberships(uuid) to ase_app;

-- 2. A person's own email and name.
create function app.person_profile(p_user_id uuid)
returns table (email text, name text)
language sql stable security definer set search_path = ''
as $$
  select u.email::text,
    nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name',
                          u.raw_user_meta_data ->> 'name', '')), '')
  from auth.users u
  where u.id = p_user_id
$$;
revoke all on function app.person_profile(uuid) from public;
grant execute on function app.person_profile(uuid) to ase_app;

-- 3. The people of the transaction's workspace: members, and anyone who
--    ever acted there (a removed member still has a name in the log).
--    Nothing outside app.current_workspace().
create function app.workspace_people()
returns table (user_id uuid, email text, name text)
language sql stable security definer set search_path = ''
as $$
  select u.id, u.email::text,
    nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name',
                          u.raw_user_meta_data ->> 'name', '')), '')
  from auth.users u
  where app.current_workspace() is not null
    and (exists (select 1 from public.members m
                 where m.workspace_id = app.current_workspace() and m.user_id = u.id)
      or exists (select 1 from public.workspace_events e
                 where e.workspace_id = app.current_workspace() and e.actor_kind = 'user'
                   and e.actor_id = u.id))
$$;
revoke all on function app.workspace_people() from public;
grant execute on function app.workspace_people() to ase_app;

-- 4. The owner may rename the workspace (PATCH /v1/workspace). The API
--    checks the role; RLS keeps ase_app to its own workspace.
grant update (name) on public.workspaces to ase_app;

-- Renames, onboarding and audience changes go to the activity log, with who.
create function app.workspaces_rename_log() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.name is distinct from old.name then
    perform app.log_event(new.id, app.current_actor(), 'rename_workspace', null,
      jsonb_build_object('from', old.name, 'to', new.name));
  end if;
  if old.onboarded_at is null and new.onboarded_at is not null then
    perform app.log_event(new.id, app.current_actor(), 'onboard', null,
      jsonb_build_object('audience', new.audience));
  elsif new.audience is distinct from old.audience then
    perform app.log_event(new.id, app.current_actor(), 'change_audience', null,
      jsonb_build_object('from', old.audience, 'to', new.audience));
  end if;
  return null;
end
$$;
revoke all on function app.workspaces_rename_log() from public;
create trigger workspaces_rename_log after update of name, audience, onboarded_at on public.workspaces
  for each row execute function app.workspaces_rename_log();
