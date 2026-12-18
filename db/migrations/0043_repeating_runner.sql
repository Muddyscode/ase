-- 0043: the runner that pays repeating payments (unit 47, the 15 rules
-- Michael approved on 18 December). Needs 0042.
--
-- Each date is paid as an ordinary payment on the payments desk, prepared in
-- the name of the owner who proposed the running terms, so every limit and
-- check still applies (rule 4). What this migration adds:
--
-- 1. spend_intents.standing_approval_minor: the most a person approved per
--    date when they approved the terms. Up to it the date needs no new
--    approval (rule 3); above it a person approves, even below the usual
--    threshold (rule 5). Only on the payments desk.
alter table public.spend_intents add column standing_approval_minor bigint,
  add constraint spend_intents_standing_approval check (
    standing_approval_minor is null
    or (standing_approval_minor between 1 and 1000000000000000 and prepared_by is not null));

-- 2. When to look again -----------------------------------------------------
-- The runner looks at a repeating payment when next_run_at has come. Any
-- change of status wakes it: an active one pays, and any other one only
-- settles a date already out (a payment sent before a pause or a stop still
-- gets its receipt, and a date not yet paid is skipped, rule 11). The runner
-- clears next_run_at when nothing is left to do.
alter table public.repeating_payments
  add column next_run_at timestamptz,
  add column lease_until timestamptz;
create index repeating_payments_due_idx on public.repeating_payments (next_run_at)
  where next_run_at is not null;

create function app.repeating_payments_wake() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.next_run_at := case when new.status = 'active' then now() end;
    new.lease_until := null;
  elsif new.status is distinct from old.status then
    new.next_run_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.repeating_payments_wake() from public;
-- Named to run after repeating_payments_guard (triggers fire by name).
create trigger repeating_payments_wake before insert or update on public.repeating_payments
  for each row execute function app.repeating_payments_wake();

-- 0042's guard, with one change: once stopped, ended or declined, only the
-- runner's own columns may move (when to look, its lease, and payments made
-- for a payment already sent before the stop).
create or replace function app.repeating_payments_guard() returns trigger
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
  if new.paid_count < old.paid_count then
    raise exception 'payments made never go down' using errcode = 'P0001';
  end if;
  if old.status in ('stopped', 'ended', 'declined') then
    if (to_jsonb(new) - array['next_run_at', 'lease_until', 'paid_count'])
       is distinct from (to_jsonb(old) - array['next_run_at', 'lease_until', 'paid_count']) then
      raise exception 'a % repeating payment does not change', old.status using errcode = 'P0001';
    end if;
    return new;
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
  if new.status in ('stopped', 'ended', 'declined') then
    new.ended_at := now();
  end if;
  return new;
end
$$;

-- Newly approved terms wake the payment they belong to.
create function app.repeating_terms_wake() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.state = 'approved' and (tg_op = 'INSERT' or old.state <> 'approved') then
    update public.repeating_payments set next_run_at = now()
    where id = new.repeating_id and workspace_id = new.workspace_id and status = 'active';
  end if;
  return null;
end
$$;
revoke all on function app.repeating_terms_wake() from public;
create trigger repeating_terms_wake after insert or update of state on public.repeating_payment_terms
  for each row execute function app.repeating_terms_wake();

-- 3. Dates and attempts ------------------------------------------------------
-- upcoming: the reminder went (rule 6); paying: an attempt is out;
-- retry_wait: a bank or network error, tried again at next_attempt_at
-- (rule 7); paid, failed, declined (a person said no or the approval ran
-- out) and skipped (missed, or no longer a date under newer terms) are final.
create table public.repeating_payment_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  repeating_id uuid not null,
  terms_id uuid not null,
  due_on date not null,
  amount_minor bigint check (amount_minor between 1 and 1000000000000000),
  state text not null check (state in
    ('upcoming', 'paying', 'retry_wait', 'paid', 'failed', 'declined', 'skipped')),
  attempts smallint not null default 0 check (attempts between 0 and 3),
  first_attempt_at timestamptz,
  next_attempt_at timestamptz,
  failure_code text check (failure_code ~ '^[a-z_]{1,64}$'),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (workspace_id, id),
  -- One row per date: a date is never paid twice (rule 8).
  unique (repeating_id, due_on),
  foreign key (workspace_id, repeating_id) references public.repeating_payments (workspace_id, id),
  foreign key (workspace_id, terms_id) references public.repeating_payment_terms (workspace_id, id),
  check ((state in ('paid', 'failed', 'declined', 'skipped')) = (finished_at is not null)),
  check ((state = 'retry_wait') = (next_attempt_at is not null)),
  check (state not in ('paying', 'retry_wait', 'paid') or (attempts >= 1 and amount_minor is not null)),
  check ((attempts = 0) = (first_attempt_at is null)),
  check ((state = 'failed') = (failure_code is not null))
);
create index repeating_runs_latest_idx on public.repeating_payment_runs (repeating_id, due_on desc);

create function app.repeating_runs_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'repeating payment dates are never deleted' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.finished_at := case when new.state in ('paid', 'failed', 'declined', 'skipped') then now() end;
    return new;
  end if;
  if new.workspace_id <> old.workspace_id or new.repeating_id <> old.repeating_id
     or new.due_on <> old.due_on or new.created_at <> old.created_at then
    raise exception 'a repeating payment date keeps its payment and day' using errcode = 'P0001';
  end if;
  if old.state in ('paid', 'failed', 'declined', 'skipped') then
    raise exception 'a % date does not change', old.state using errcode = 'P0001';
  end if;
  if new.attempts < old.attempts then
    raise exception 'attempts never go down' using errcode = 'P0001';
  end if;
  if old.first_attempt_at is not null and new.first_attempt_at <> old.first_attempt_at then
    raise exception 'the first attempt time never changes' using errcode = 'P0001';
  end if;
  if new.state in ('paid', 'failed', 'declined', 'skipped') then
    new.finished_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.repeating_runs_guard() from public;
create trigger repeating_runs_guard before insert or update or delete on public.repeating_payment_runs
  for each row execute function app.repeating_runs_guard();

create table public.repeating_payment_attempts (
  workspace_id uuid not null,
  run_id uuid not null,
  attempt_no smallint not null check (attempt_no between 1 and 3),
  -- Set once the payment exists; null only between asking and hearing back.
  intent_id uuid unique,
  created_at timestamptz not null default now(),
  primary key (run_id, attempt_no),
  foreign key (workspace_id, run_id) references public.repeating_payment_runs (workspace_id, id),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id)
);

create function app.repeating_attempts_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'repeating payment attempts are never deleted' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    return new;
  end if;
  if (to_jsonb(new) - 'intent_id') is distinct from (to_jsonb(old) - 'intent_id')
     or old.intent_id is not null then
    raise exception 'an attempt only learns its payment, once' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.repeating_attempts_guard() from public;
create trigger repeating_attempts_guard before insert or update or delete
  on public.repeating_payment_attempts
  for each row execute function app.repeating_attempts_guard();

-- A payment made for a date moving (settled, failed, approved, expired) wakes
-- the runner, so a receipt or a retry doesn't wait for the next check.
create function app.repeating_intent_wake() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.repeating_payments rp set next_run_at = now()
  from public.repeating_payment_attempts a
  join public.repeating_payment_runs r on r.id = a.run_id
  where a.intent_id = new.id and rp.id = r.repeating_id;
  return null;
end
$$;
revoke all on function app.repeating_intent_wake() from public;
create trigger spend_intents_repeating_wake after update of status on public.spend_intents
  for each row when (new.status is distinct from old.status)
  execute function app.repeating_intent_wake();

-- The runner, across workspaces: claim what is due (a lease, so two ticks
-- never work on one payment), then work inside each workspace as ase_app.
create function app.claim_repeating(p_limit integer, p_lease_ms integer, p_now timestamptz)
returns table (id uuid, workspace_id uuid, seen_next_run_at timestamptz)
language sql security definer set search_path = ''
as $$
  with due as (
    select rp.id, rp.next_run_at from public.repeating_payments rp
    where rp.next_run_at <= p_now
      and (rp.lease_until is null or rp.lease_until <= p_now)
    order by rp.next_run_at, rp.id
    limit least(greatest(p_limit, 1), 25)
    for update of rp skip locked
  )
  update public.repeating_payments rp
    set lease_until = p_now + p_lease_ms * interval '1 millisecond'
  from due
  where rp.id = due.id
  returning rp.id, rp.workspace_id, due.next_run_at
$$;
revoke all on function app.claim_repeating(integer, integer, timestamptz) from public;
grant execute on function app.claim_repeating(integer, integer, timestamptz) to ase_app;

-- When to look next, and let go. A wake that came while the runner worked
-- (next_run_at no longer what it claimed) is kept if it is sooner.
create function app.release_repeating(p_id uuid, p_next timestamptz, p_seen timestamptz)
returns void
language sql security definer set search_path = ''
as $$
  update public.repeating_payments
    set next_run_at = case
          when next_run_at is distinct from p_seen and next_run_at is not null
            then least(next_run_at, coalesce(p_next, next_run_at))
          else p_next
        end,
        lease_until = null
  where id = p_id and workspace_id = app.current_workspace()
$$;
revoke all on function app.release_repeating(uuid, timestamptz, timestamptz) from public;
grant execute on function app.release_repeating(uuid, timestamptz, timestamptz) to ase_app;

-- For the minute cron's guard (db/ops/worker-tick.sql).
create function app.repeating_due(p_now timestamptz) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.repeating_payments rp
                 where rp.next_run_at <= p_now
                   and (rp.lease_until is null or rp.lease_until <= p_now))
$$;
revoke all on function app.repeating_due(timestamptz) from public;
grant execute on function app.repeating_due(timestamptz) to ase_app;

alter table public.repeating_payment_runs enable row level security;
create policy repeating_runs_app on public.repeating_payment_runs to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_runs_member_read on public.repeating_payment_runs for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payment_runs from anon, authenticated, ase_app;
grant select, insert, update on public.repeating_payment_runs to ase_app;
grant select on public.repeating_payment_runs to authenticated;

alter table public.repeating_payment_attempts enable row level security;
create policy repeating_attempts_app on public.repeating_payment_attempts to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy repeating_attempts_member_read on public.repeating_payment_attempts
  for select to authenticated
  using (app.sees_repeating(workspace_id));
revoke all on public.repeating_payment_attempts from anon, authenticated, ase_app;
grant select, insert, update on public.repeating_payment_attempts to ase_app;
grant select on public.repeating_payment_attempts to authenticated;

-- 5. Notices (before 4, which writes them) ------------------------------------
alter table public.notification_preferences
  add column repeating_payments boolean not null default true;

alter table public.notifications
  add column repeating_id uuid,
  add constraint notifications_repeating_fk foreign key (workspace_id, repeating_id)
    references public.repeating_payments (workspace_id, id),
  add constraint notifications_repeating_kind check ((kind = 'repeating_payment') = (repeating_id is not null));

do $$
declare
  c text;
begin
  -- 0025's kind check has no name of its own; find it by what it says.
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'public.notifications'::regclass and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%product_news%'
  loop
    execute format('alter table public.notifications drop constraint %I', c);
  end loop;
end
$$;
alter table public.notifications add constraint notifications_kind check (kind in
  ('approval_waiting', 'daily_summary', 'payment_problem', 'product_news', 'repeating_payment'));

create or replace function app.wants_notice(p_workspace_id uuid, p_user_id uuid, p_kind text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case p_kind
    when 'approval_waiting' then coalesce(p.approvals_waiting, true)
    when 'daily_summary' then coalesce(p.daily_summary, true)
    when 'payment_problem' then coalesce(p.payment_problems, true)
    when 'product_news' then coalesce(p.product_news, false)
    when 'repeating_payment' then coalesce(p.repeating_payments, true)
    else false
  end
  from (select 1) one
  left join public.notification_preferences p
    on p.workspace_id = p_workspace_id and p.user_id = p_user_id
$$;

-- A notice about a repeating payment goes to its owners and trusted
-- approvers, the people who can pause, resume or stop it (rule 11). Each
-- person's switch decides whether it is written (0025). The inner function
-- is for this migration's own triggers; the runner, as ase_app, calls the
-- outer one, which keeps to the workspace it works in.
create function app.repeating_notice(p_repeating_id uuid, p_title text, p_body text)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.notifications (workspace_id, user_id, kind, title, body, repeating_id)
  select rp.workspace_id, m.user_id, 'repeating_payment', p_title, p_body, rp.id
  from public.repeating_payments rp
  join public.members m on m.workspace_id = rp.workspace_id and m.role in ('owner', 'approver')
  where rp.id = p_repeating_id
$$;
revoke all on function app.repeating_notice(uuid, text, text) from public;

create function app.notify_repeating(p_repeating_id uuid, p_title text, p_body text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.repeating_payments rp
                 where rp.id = p_repeating_id and rp.workspace_id = app.current_workspace()) then
    raise exception 'not a repeating payment of this workspace' using errcode = 'P0001';
  end if;
  perform app.repeating_notice(p_repeating_id, p_title, p_body);
end
$$;
revoke all on function app.notify_repeating(uuid, text, text) from public;
grant execute on function app.notify_repeating(uuid, text, text) to ase_app;

-- 4. A bank detail change pauses what pays that payee (rule 10) -------------
-- 0022 makes a change of bank details a new payee that replaces the old one.
-- Whatever runs on approved terms paying the old payee pauses until a person
-- confirms new terms; one already paused for another reason now waits for
-- that too.
create function app.repeating_pause_on_bank_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select rp.id, rp.label from public.repeating_payments rp
    join public.repeating_payment_terms t
      on t.repeating_id = rp.id and t.workspace_id = rp.workspace_id and t.state = 'approved'
    where rp.workspace_id = new.workspace_id
      and t.payee_id = new.replaces_payee_id
      and rp.status in ('active', 'paused')
      and rp.pause_reason is distinct from 'bank_change'
  loop
    update public.repeating_payments set status = 'paused', pause_reason = 'bank_change'
    where id = r.id;
    perform app.repeating_notice(r.id,
      left(r.label || ' is paused', 200),
      'The bank details for this payee changed, so this repeating payment is paused. '
      || 'Check the new details and approve the payment again to start it.');
  end loop;
  return null;
end
$$;
revoke all on function app.repeating_pause_on_bank_change() from public;
create trigger payees_repeating_bank_change after insert on public.payees
  for each row when (new.replaces_payee_id is not null)
  execute function app.repeating_pause_on_bank_change();
