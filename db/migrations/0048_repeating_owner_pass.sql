-- 0048: an owner's yes past a limit, for one repeating payment date (unit
-- 61; Michael's rules of 21 December). Needs 0043.
--
-- Three days before a date, the runner plans it and checks it against the
-- limits as they stand. If a limit an owner can pass would stop it (the
-- one-payment cap, the budget, payments per hour, allowed hours), owners
-- and approvers hear which, and an owner can approve that date past it.
-- On the day, a date such a limit stops waits for an owner instead of
-- failing; it is looked at again every 4 hours and declined after 72, and a
-- declined date never counts toward the three failures that pause.
--
-- The payment made with an owner's yes carries it, so the engine passes
-- exactly those limits for that payment and the receipt says which, and who.

-- 1. Dates: a held state, when it was reminded and held, what stops it, and
--    an owner's yes.
alter table public.repeating_payment_runs drop constraint repeating_payment_runs_state_check;
alter table public.repeating_payment_runs add constraint repeating_payment_runs_state_check
  check (state in ('upcoming', 'held', 'paying', 'retry_wait', 'paid', 'failed', 'declined',
                   'skipped'));
-- A held date may be tried again once an owner says yes, so a few more tries.
alter table public.repeating_payment_runs drop constraint repeating_payment_runs_attempts_check;
alter table public.repeating_payment_runs add constraint repeating_payment_runs_attempts_check
  check (attempts between 0 and 6);
alter table public.repeating_payment_attempts
  drop constraint repeating_payment_attempts_attempt_no_check;
alter table public.repeating_payment_attempts
  add constraint repeating_payment_attempts_attempt_no_check check (attempt_no between 1 and 6);

alter table public.repeating_payment_runs
  add column reminded_at timestamptz,
  add column held_since timestamptz,
  -- When owners last heard about a held date.
  add column held_notice_at timestamptz,
  -- The passable limits that stopped it, at the check three days before or
  -- on the day. An owner's yes covers these and no others.
  add column limits_stopping text[] check (limits_stopping <@ array['single_payment_cap',
    'period_budget', 'velocity', 'time_window']),
  add column pass_limits text[] check (pass_limits <@ array['single_payment_cap',
    'period_budget', 'velocity', 'time_window'] and cardinality(pass_limits) >= 1),
  add column pass_by uuid references auth.users (id),
  add column pass_at timestamptz,
  add constraint repeating_runs_held check ((state = 'held') <= (held_since is not null)),
  add constraint repeating_runs_pass check (
    (pass_limits is null) = (pass_by is null) and (pass_by is null) = (pass_at is null));

-- Only app.pass_repeating_date writes an owner's yes.
create function app.repeating_runs_pass_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.pass_limits, new.pass_by, new.pass_at)
       is distinct from (old.pass_limits, old.pass_by, old.pass_at)
     and coalesce(current_setting('app.passing_date', true), '') <> 'on' then
    raise exception 'an owner''s yes past a limit is given only through app.pass_repeating_date'
      using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function app.repeating_runs_pass_guard() from public;
create trigger repeating_runs_pass_guard before update on public.repeating_payment_runs
  for each row execute function app.repeating_runs_pass_guard();

-- 2. The yes itself (unit 61, rules 4 and 8): an owner of the workspace,
--    for a date not yet paid, past the limits that stop it. A second yes
--    adds to the first. It wakes the runner.
create function app.pass_repeating_date(p_user uuid, p_run uuid)
returns text[]
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.repeating_payment_runs%rowtype;
  passed text[];
begin
  select * into r from public.repeating_payment_runs x
   where x.id = p_run and x.workspace_id = app.current_workspace() for update;
  if not found then
    raise exception 'no such date' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.members m where m.workspace_id = r.workspace_id
                 and m.user_id = p_user and m.role = 'owner') then
    raise exception 'only an owner approves a date past a limit' using errcode = '42501';
  end if;
  if r.state not in ('upcoming', 'held') then
    raise exception 'this date is %', r.state using errcode = 'P0001';
  end if;
  if r.limits_stopping is null or cardinality(r.limits_stopping) = 0 then
    raise exception 'no limit stops this date' using errcode = 'P0001';
  end if;
  passed := array(select distinct l from unnest(coalesce(r.pass_limits, '{}') || r.limits_stopping) l
                  order by l);
  perform set_config('app.passing_date', 'on', true);
  update public.repeating_payment_runs
     set pass_limits = passed, pass_by = p_user, pass_at = now()
   where id = r.id;
  perform set_config('app.passing_date', 'off', true);
  update public.repeating_payments set next_run_at = now() where id = r.repeating_id;
  return passed;
end
$$;
revoke all on function app.pass_repeating_date(uuid, uuid) from public;
grant execute on function app.pass_repeating_date(uuid, uuid) to ase_app;

-- 3. The payment carries the yes, so a later decision on it (a person's
--    approval) judges it the same way, and the receipt names it.
alter table public.spend_intents
  add column owner_pass_limits text[] check (owner_pass_limits <@ array['single_payment_cap',
    'period_budget', 'velocity', 'time_window'] and cardinality(owner_pass_limits) >= 1),
  add column owner_pass_by uuid references auth.users (id),
  add constraint spend_intents_owner_pass check (
    (owner_pass_limits is null) = (owner_pass_by is null)
    and (owner_pass_by is null or standing_approval_minor is not null));

-- 4. A payment may carry an owner's yes only when that yes was given through
--    app.pass_repeating_date for the date this payment pays (the runner's
--    key names the repeating payment and the date), by someone who is still
--    an owner, and only for limits that yes covers. A payment never changes
--    after it is made (0003), so this is checked once.
create function app.spend_intents_owner_pass_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.owner_pass_by is null then
    return new;
  end if;
  if not exists (select 1 from public.members m where m.workspace_id = new.workspace_id
                 and m.user_id = new.owner_pass_by and m.role = 'owner') then
    raise exception 'only an owner''s yes passes a limit' using errcode = '42501';
  end if;
  if not exists (select 1 from public.repeating_payment_runs r
                 where r.workspace_id = new.workspace_id
                   and new.idempotency_key like 'repeating:' || r.repeating_id::text || ':'
                         || to_char(r.due_on, 'YYYY-MM-DD') || ':%'
                   and r.pass_by = new.owner_pass_by
                   and r.pass_limits @> new.owner_pass_limits
                   and r.state in ('upcoming', 'held', 'paying', 'retry_wait')) then
    raise exception 'no owner''s yes covers these limits for this date' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_owner_pass_guard() from public;
create trigger spend_intents_owner_pass_guard before insert on public.spend_intents
  for each row execute function app.spend_intents_owner_pass_guard();
