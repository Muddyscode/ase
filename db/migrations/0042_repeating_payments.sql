-- 0042: repeating payments (Michael approved the 15 rules on 18 December).
--
-- A repeating payment is a transfer to a saved payee, or a bill, on a weekly,
-- monthly or yearly schedule on Lagos time, in naira only. Three tables:
--
-- - repeating_payments: one row per repeating payment, with its name, status
--   and the runner's two counters (payments made, failures in a row).
-- - repeating_payment_terms: what it pays, to whom and when. Terms are never
--   edited: a change is a new version that needs approval again (rule 3).
--   While new terms wait, the approved ones keep running.
-- - repeating_payment_answers: who approved or declined a version of terms,
--   when that version is above the owner's own line (rule 12).
-- - repeating_payment_date_amounts: the amount a person set for one date of a
--   bill that varies ("up to"). The newest one for a date counts.
--
-- The API connects as ase_app and writes in the person's name. Members who
-- see the money may read the rows directly. Nothing here runs a payment: the
-- runner (a later unit) prepares an ordinary desk payment for each date, so
-- every limit and check still applies (rule 4).

create table public.repeating_payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  label text not null check (char_length(btrim(label)) between 1 and 60),
  status text not null default 'awaiting_approval' check (status in
    ('awaiting_approval', 'active', 'paused', 'stopped', 'ended', 'declined')),
  pause_reason text check (pause_reason in ('person', 'failures', 'bank_change')),
  -- Payments made, for "ends after N payments": a skipped date doesn't count.
  paid_count integer not null default 0 check (paid_count >= 0),
  -- Dates in a row that failed after their retries; 3 pauses it (rule 9).
  failures_in_row integer not null default 0 check (failures_in_row between 0 and 3),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  unique (workspace_id, id),
  check ((status = 'paused') = (pause_reason is not null)),
  check ((status in ('stopped', 'ended', 'declined')) = (ended_at is not null))
);
create index repeating_payments_ws_idx on public.repeating_payments (workspace_id, created_at desc);

create table app.repeating_transitions (
  from_status text not null,
  to_status text not null,
  primary key (from_status, to_status)
);
insert into app.repeating_transitions (from_status, to_status) values
  ('awaiting_approval', 'active'),
  ('awaiting_approval', 'declined'),
  ('awaiting_approval', 'stopped'),
  ('active', 'paused'),
  ('active', 'stopped'),
  ('active', 'ended'),
  ('paused', 'active'),
  ('paused', 'stopped'),
  ('paused', 'ended');

-- The workspace, creator and creation time never change; status moves only
-- along the allowed paths. A paused payment may switch its reason to a bank
-- change, which is the stricter one (rule 10).
create function app.repeating_payments_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'repeating payments are never deleted: stop them instead' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'awaiting_approval' and new.status <> 'active' then
      raise exception 'a repeating payment starts awaiting approval or active' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from public.members m
      where m.workspace_id = new.workspace_id and m.user_id = new.created_by and m.role = 'owner'
    ) then
      raise exception 'only an owner sets up a repeating payment' using errcode = 'P0001';
    end if;
    new.created_at := now();
    return new;
  end if;
  if new.workspace_id <> old.workspace_id or new.created_by <> old.created_by
     or new.created_at <> old.created_at then
    raise exception 'a repeating payment keeps its workspace and creator' using errcode = 'P0001';
  end if;
  if old.status in ('stopped', 'ended', 'declined') then
    raise exception 'a % repeating payment does not change', old.status using errcode = 'P0001';
  end if;
  if new.status <> old.status and not exists (
    select 1 from app.repeating_transitions t
    where t.from_status = old.status and t.to_status = new.status
  ) then
    raise exception 'repeating payment cannot go from % to %', old.status, new.status
      using errcode = 'P0001';
  end if;
  if new.status = old.status and new.status = 'paused'
     and new.pause_reason is distinct from old.pause_reason
     and new.pause_reason <> 'bank_change' then
    raise exception 'a paused repeating payment can only switch to a bank change pause'
      using errcode = 'P0001';
  end if;
  if new.paid_count < old.paid_count then
    raise exception 'payments made never go down' using errcode = 'P0001';
  end if;
  if new.status in ('stopped', 'ended', 'declined') then
    new.ended_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.repeating_payments_guard() from public;
create trigger repeating_payments_guard before insert or update or delete on public.repeating_payments
  for each row execute function app.repeating_payments_guard();

create table public.repeating_payment_terms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repeating_id uuid not null,
  version integer not null check (version >= 1),
  rail text not null check (rail in ('transfer', 'bill')),
  payee_id uuid not null,
  currency text not null default 'NGN' check (currency = 'NGN'),
  amount_kind text not null check (amount_kind in ('fixed', 'up_to')),
  amount_minor bigint not null check (amount_minor between 1 and 1000000000000000),
  ceiling_minor bigint check (ceiling_minor between 1 and 1000000000000000),
  every text not null check (every in ('week', 'month', 'year')),
  starts_on date not null,
  ends text not null check (ends in ('never', 'on_date', 'after_count')),
  ends_on date,
  end_count integer check (end_count between 1 and 1000),
  state text not null default 'awaiting_approval'
    check (state in ('awaiting_approval', 'approved', 'declined', 'replaced')),
  proposed_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (workspace_id, id),
  unique (repeating_id, version),
  foreign key (workspace_id, repeating_id) references public.repeating_payments (workspace_id, id),
  foreign key (workspace_id, payee_id) references public.payees (workspace_id, id),
  -- "Up to" is for bills, and its ceiling covers the usual amount (rules 1, 5).
  check ((amount_kind = 'up_to') = (ceiling_minor is not null)),
  check (amount_kind = 'fixed' or rail = 'bill'),
  check (ceiling_minor is null or ceiling_minor >= amount_minor),
  check ((ends = 'on_date') = (ends_on is not null)),
  check ((ends = 'after_count') = (end_count is not null)),
  check (ends_on is null or ends_on >= starts_on),
  check ((state = 'awaiting_approval') = (decided_at is null))
);
-- At most one version waits and at most one runs.
create unique index repeating_terms_one_waiting on public.repeating_payment_terms (repeating_id)
  where state = 'awaiting_approval';
create unique index repeating_terms_one_approved on public.repeating_payment_terms (repeating_id)
  where state = 'approved';

-- Terms are never edited: only their state moves, awaiting -> approved or
-- declined, and approved -> replaced when a newer version is approved. A
-- transfer goes to a bank account and a bill to a biller.
create function app.repeating_terms_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  payee_kind text;
begin
  if tg_op = 'DELETE' then
    raise exception 'repeating payment terms are never deleted' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    select p.kind into payee_kind from public.payees p
    where p.workspace_id = new.workspace_id and p.id = new.payee_id;
    if payee_kind is distinct from (case new.rail when 'transfer' then 'bank_account' else 'biller' end) then
      raise exception 'a % repeats to a %', new.rail,
        (case new.rail when 'transfer' then 'bank account' else 'biller' end) using errcode = 'P0001';
    end if;
    if new.state <> 'awaiting_approval' and new.state <> 'approved' then
      raise exception 'new terms wait for approval or start approved' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from public.members m
      where m.workspace_id = new.workspace_id and m.user_id = new.proposed_by and m.role = 'owner'
    ) then
      raise exception 'only an owner sets or changes a repeating payment' using errcode = 'P0001';
    end if;
    new.created_at := now();
    new.decided_at := case when new.state = 'approved' then now() end;
    return new;
  end if;
  if (to_jsonb(new) - 'state' - 'decided_at') is distinct from (to_jsonb(old) - 'state' - 'decided_at') then
    raise exception 'repeating payment terms are never edited: propose new ones' using errcode = 'P0001';
  end if;
  if new.state = old.state then
    return new;
  end if;
  if not ((old.state = 'awaiting_approval' and new.state in ('approved', 'declined'))
          or (old.state = 'approved' and new.state = 'replaced')) then
    raise exception 'repeating payment terms cannot go from % to %', old.state, new.state
      using errcode = 'P0001';
  end if;
  if new.state in ('approved', 'declined') then
    new.decided_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.repeating_terms_guard() from public;
create trigger repeating_terms_guard before insert or update or delete on public.repeating_payment_terms
  for each row execute function app.repeating_terms_guard();

create table public.repeating_payment_answers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  terms_id uuid not null,
  user_id uuid not null references auth.users (id),
  step smallint not null check (step in (1, 2)),
  answer text not null check (answer in ('approve', 'decline')),
  answered_at timestamptz not null default now(),
  foreign key (workspace_id, terms_id) references public.repeating_payment_terms (workspace_id, id),
  unique (terms_id, step),
  unique (terms_id, user_id)
);

-- Who may answer, and which step, is the approval ladder's call in the API
-- (the same rules as a one-off payment). Here: the answerer is a member, is
-- not the person who proposed the terms, and the terms are still waiting.
create function app.repeating_answers_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  t record;
begin
  select rt.state, rt.proposed_by into t from public.repeating_payment_terms rt
  where rt.workspace_id = new.workspace_id and rt.id = new.terms_id;
  if t.state is distinct from 'awaiting_approval' then
    raise exception 'these terms are not waiting for an answer' using errcode = 'P0001';
  end if;
  if new.user_id = t.proposed_by then
    raise exception 'the person who set it up cannot approve it' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.user_id
      and m.role in ('owner', 'approver')
  ) then
    raise exception 'only an owner or approver answers' using errcode = 'P0001';
  end if;
  new.answered_at := now();
  return new;
end
$$;
revoke all on function app.repeating_answers_check() from public;
create trigger repeating_answers_check before insert on public.repeating_payment_answers
  for each row execute function app.repeating_answers_check();
create trigger repeating_answers_append_only before update or delete on public.repeating_payment_answers
  for each row execute function app.forbid_change();

create table public.repeating_payment_date_amounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repeating_id uuid not null,
  due_on date not null,
  amount_minor bigint not null check (amount_minor between 1 and 1000000000000000),
  set_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, repeating_id) references public.repeating_payments (workspace_id, id)
);
create index repeating_date_amounts_idx
  on public.repeating_payment_date_amounts (repeating_id, due_on, created_at desc, id desc);

create function app.repeating_date_amounts_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.set_by
      and m.role in ('owner', 'approver')
  ) then
    raise exception 'only an owner or approver sets a date''s amount' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.repeating_date_amounts_check() from public;
create trigger repeating_date_amounts_check before insert on public.repeating_payment_date_amounts
  for each row execute function app.repeating_date_amounts_check();
create trigger repeating_date_amounts_append_only before update or delete
  on public.repeating_payment_date_amounts
  for each row execute function app.forbid_change();

-- Access: the API as ase_app, inside the request's workspace; members who
-- see the money read directly. Developers don't see money.
create function app.sees_repeating(ws uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.workspace_id = ws and m.user_id = auth.uid() and m.role <> 'developer'
  )
$$;
revoke all on function app.sees_repeating(uuid) from public;
grant execute on function app.sees_repeating(uuid) to authenticated;

alter table public.repeating_payments enable row level security;
create policy repeating_payments_app on public.repeating_payments to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_payments_member_read on public.repeating_payments for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payments from anon, authenticated, ase_app;
grant select, insert, update on public.repeating_payments to ase_app;
grant select on public.repeating_payments to authenticated;

alter table public.repeating_payment_terms enable row level security;
create policy repeating_terms_app on public.repeating_payment_terms to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_terms_member_read on public.repeating_payment_terms for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payment_terms from anon, authenticated, ase_app;
grant select, insert, update on public.repeating_payment_terms to ase_app;
grant select on public.repeating_payment_terms to authenticated;

alter table public.repeating_payment_answers enable row level security;
create policy repeating_answers_app on public.repeating_payment_answers to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_answers_member_read on public.repeating_payment_answers for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payment_answers from anon, authenticated, ase_app;
grant select, insert on public.repeating_payment_answers to ase_app;
grant select on public.repeating_payment_answers to authenticated;

alter table public.repeating_payment_date_amounts enable row level security;
create policy repeating_date_amounts_app on public.repeating_payment_date_amounts to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_date_amounts_member_read on public.repeating_payment_date_amounts
  for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payment_date_amounts from anon, authenticated, ase_app;
grant select, insert on public.repeating_payment_date_amounts to ase_app;
grant select on public.repeating_payment_date_amounts to authenticated;

revoke all on app.repeating_transitions from public;
