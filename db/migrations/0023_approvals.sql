-- 0023: approvals and payments a person prepares (ADR 0016 rules 7, 8, 11,
-- 18 and 19; ADR 0017, 0023). Each answer a person gives is one row. The
-- database refuses an answer the rules forbid; writing the final decision
-- and moving the intent stay with the application, as today.

-- 1. Who prepared a payment. Null: the agent did. Otherwise a person on the
--    payments desk, who must be an owner, approver or payer of the workspace.
alter table public.spend_intents add column prepared_by uuid references auth.users (id);

create function app.spend_intents_preparer() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.prepared_by is not null and not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.prepared_by
      and m.role in ('owner', 'approver', 'payer')
  ) then
    raise exception 'only an owner, approver or payer of the workspace can prepare a payment'
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_preparer() from public;
create trigger spend_intents_preparer before insert on public.spend_intents
  for each row execute function app.spend_intents_preparer();

-- 2. Answers.
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  user_id uuid not null references auth.users (id),
  step smallint not null check (step in (1, 2)),
  answer text not null check (answer in ('approve', 'decline')),
  reason text check (char_length(btrim(reason)) between 1 and 1000),
  -- When the person last signed in, from their token. Kept as proof.
  signed_in_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  unique (intent_id, user_id),
  unique (intent_id, step),
  check (signed_in_at <= created_at)
);
create index approvals_ws_idx on public.approvals (workspace_id, created_at desc);
create trigger approvals_append_only before update or delete on public.approvals
  for each row execute function app.forbid_change();

-- What a payment is worth in kobo: its amount for naira, the locked quote
-- for dollars (null if no quote is locked yet).
create function app.intent_naira_minor(p_intent_id uuid) returns bigint
language sql stable security definer set search_path = ''
as $$
  select case when i.currency = 'NGN' then i.amount_minor else q.sell_minor end
  from public.spend_intents i
  left join public.fx_quotes q on q.intent_id = i.id and q.locked_at is not null
  where i.id = p_intent_id
$$;
revoke all on function app.intent_naira_minor(uuid) from public;

create function app.approvals_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  intent record;
  member record;
  naira bigint;
  ladder_max bigint;
begin
  new.created_at := now();
  -- One answer at a time per payment.
  select i.status, i.prepared_by into intent from public.spend_intents i
  where i.id = new.intent_id and i.workspace_id = new.workspace_id
  for update;
  if not found then
    raise exception 'no such payment in this workspace' using errcode = 'P0001';
  end if;
  if intent.status <> 'awaiting_approval' then
    raise exception 'this payment is not waiting for approval' using errcode = 'P0001';
  end if;
  if intent.prepared_by = new.user_id then
    raise exception 'nobody approves a payment they prepared' using errcode = 'P0001';
  end if;

  select m.role, m.approval_limit_minor into member from public.members m
  where m.workspace_id = new.workspace_id and m.user_id = new.user_id;
  if not found or member.role not in ('owner', 'approver') then
    raise exception 'only an owner or approver can answer' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.approvals a where a.intent_id = new.intent_id and a.answer = 'decline') then
    raise exception 'this payment was declined' using errcode = 'P0001';
  end if;

  naira := app.intent_naira_minor(new.intent_id);
  select l.single_approver_max_minor into ladder_max from public.approval_ladders l
  where l.workspace_id = new.workspace_id order by l.version desc limit 1;

  if new.step = 1 then
    if naira is not null and naira > ladder_max and member.role <> 'owner' then
      raise exception 'above the single-approver maximum, the owner approves first'
        using errcode = 'P0001';
    end if;
  else
    if naira is null or naira <= ladder_max then
      raise exception 'this payment needs one approval only' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from public.approvals a
      where a.intent_id = new.intent_id and a.step = 1 and a.answer = 'approve'
    ) then
      raise exception 'step 2 comes after the owner approves' using errcode = 'P0001';
    end if;
  end if;

  if new.answer = 'approve' then
    if naira is null then
      raise exception 'lock the price before approving a dollar payment' using errcode = 'P0001';
    end if;
    if member.role = 'approver' and member.approval_limit_minor < naira then
      raise exception 'this payment is above your approval limit' using errcode = 'P0001';
    end if;
    -- Above ₦5,000,000, a sign-in within the last 15 minutes.
    if naira > 500000000 and new.signed_in_at < new.created_at - interval '15 minutes' then
      raise exception 'sign in again to approve a payment this large' using errcode = 'P0001';
    end if;
  end if;
  return new;
end
$$;
revoke all on function app.approvals_check() from public;
create trigger approvals_check before insert on public.approvals
  for each row execute function app.approvals_check();

-- The API writes answers, because it reads the sign-in time from the
-- person's token. Members read them.
alter table public.approvals enable row level security;
create policy approvals_app on public.approvals to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy approvals_member_read on public.approvals for select to authenticated
  using (app.is_member(workspace_id));
revoke all on public.approvals from anon, authenticated, ase_app;
grant select, insert on public.approvals to ase_app;
grant select on public.approvals to authenticated;
