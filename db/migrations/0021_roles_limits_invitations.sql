-- 0021: five roles, approval limits and invitations (ADR 0016 rules 5 to 10;
-- ADR 0017, 0021). Who may do what is checked in the application; these
-- rules only hold the shape of the team.

-- 1. Roles and limits. Approvers who were added before limits existed get
--    ₦5,000,000 (500,000,000 kobo), the most one approver can approve alone
--    under the ladder, so nothing they could approve before changes.
alter table public.members drop constraint members_role_check;
alter table public.members
  add constraint members_role_check
    check (role in ('owner', 'approver', 'payer', 'finance_viewer', 'developer')),
  add column approval_limit_minor bigint check (approval_limit_minor > 0);
update public.members set approval_limit_minor = 500000000 where role = 'approver';
alter table public.members add constraint members_approver_limit
  check ((role = 'approver') = (approval_limit_minor is not null));

grant update (role, approval_limit_minor), delete on public.members to ase_app;

-- A workspace always keeps an owner. Removing a sandbox (0019) takes away
-- every member on purpose, so a removed sandbox is the one exception.
create function app.guard_last_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role = 'owner'
     and not exists (select 1 from public.members m
                     where m.workspace_id = old.workspace_id and m.role = 'owner')
     and not exists (select 1 from public.workspaces w
                     where w.id = old.workspace_id and w.sandbox_status = 'removed') then
    raise exception 'a workspace keeps at least one owner' using errcode = '23514';
  end if;
  return null;
end
$$;
create trigger members_last_owner after update of role or delete on public.members
  for each row execute function app.guard_last_owner();

-- A household has one owner and at most one approver, and no other roles.
-- Checked at commit, so the owner can hand over to the approver in one go.
create function app.household_shape_ok(p_workspace_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select not exists (select 1 from public.workspaces w
                     where w.id = p_workspace_id and w.audience = 'household')
      or ((select count(*) from public.members m
           where m.workspace_id = p_workspace_id and m.role = 'owner') <= 1
          and (select count(*) from public.members m
               where m.workspace_id = p_workspace_id and m.role = 'approver') <= 1
          and not exists (select 1 from public.members m
                          where m.workspace_id = p_workspace_id
                            and m.role not in ('owner', 'approver')))
$$;
revoke all on function app.household_shape_ok(uuid) from public;

create function app.guard_household_shape() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ws uuid := (to_jsonb(new) ->> case when tg_table_name = 'workspaces' then 'id'
                                       else 'workspace_id' end)::uuid;
begin
  if not app.household_shape_ok(ws) then
    raise exception 'a household has one owner and at most one approver'
      using errcode = '23514';
  end if;
  return null;
end
$$;
create constraint trigger members_household_shape after insert or update on public.members
  deferrable initially deferred
  for each row execute function app.guard_household_shape();
create constraint trigger workspaces_household_shape after update of audience on public.workspaces
  deferrable initially deferred
  for each row execute function app.guard_household_shape();

-- 2. Invitations (rule 10). The token is only in the email; the hash is kept.
--    An invitation lasts exactly 7 days. To invite the same email again, the
--    app first revokes the open one.
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  email text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+$'
                             and char_length(email) <= 320),
  role text not null check (role in ('owner', 'approver', 'payer', 'finance_viewer', 'developer')),
  approval_limit_minor bigint check (approval_limit_minor > 0),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id),
  revoked_at timestamptz,
  check ((role = 'approver') = (approval_limit_minor is not null)),
  check (expires_at = created_at + interval '168 hours'),
  check ((accepted_at is null) = (accepted_by is null)),
  check (accepted_at is null or revoked_at is null)
);
create unique index invitations_one_open_idx on public.invitations (workspace_id, email)
  where accepted_at is null and revoked_at is null;

create function app.set_invitation_expiry() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.expires_at := new.created_at + interval '168 hours';
  return new;
end
$$;
create trigger invitations_expiry before insert on public.invitations
  for each row execute function app.set_invitation_expiry();

-- Only revoked_at (by the app) and the acceptance (by accept_invitation) change.
create trigger invitations_guard before update or delete on public.invitations
  for each row execute function app.allow_only_columns('revoked_at', 'accepted_at', 'accepted_by');
create function app.guard_invitation_final() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.accepted_at is not null or old.revoked_at is not null then
    raise exception 'an accepted or revoked invitation is final' using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger invitations_final before update on public.invitations
  for each row execute function app.guard_invitation_final();

alter table public.invitations enable row level security;
create policy invitations_app on public.invitations to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
revoke all on public.invitations from anon, authenticated, ase_app;
grant select, insert on public.invitations to ase_app;
grant update (revoked_at) on public.invitations to ase_app;

-- Accept an invitation as the signed-in person: the token's hash, the expiry
-- and the email must all match. Adds the member and marks the invitation in
-- one transaction. Runs as the owner because the person is not yet a member
-- of the workspace the app would have to be scoped to.
create function app.accept_invitation(p_token text, p_user_id uuid, p_email text)
returns table (workspace_id uuid, role text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  inv public.invitations;
begin
  select * into inv from public.invitations i
  where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  for update;
  if not found or inv.revoked_at is not null then
    raise exception 'no such invitation' using errcode = 'P0002';
  end if;
  if inv.accepted_at is not null then
    raise exception 'invitation already used' using errcode = '23505';
  end if;
  if inv.expires_at <= now() then
    raise exception 'invitation expired' using errcode = '22023';
  end if;
  if inv.email <> lower(btrim(coalesce(p_email, ''))) then
    raise exception 'invitation is for another email' using errcode = '42501';
  end if;
  if exists (select 1 from public.members m
             where m.workspace_id = inv.workspace_id and m.user_id = p_user_id) then
    raise exception 'already a member' using errcode = '23505';
  end if;
  insert into public.members (workspace_id, user_id, role, approval_limit_minor)
  values (inv.workspace_id, p_user_id, inv.role, inv.approval_limit_minor);
  update public.invitations set accepted_at = now(), accepted_by = p_user_id
  where id = inv.id;
  return query select inv.workspace_id, inv.role;
end
$$;
revoke all on function app.accept_invitation(text, uuid, text) from public;
grant execute on function app.accept_invitation(text, uuid, text) to ase_app;
