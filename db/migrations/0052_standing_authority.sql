-- 0052: authorise a bill once and it pays (unit 68; Michael's four rules of
-- 29 December). Needs 0042, 0043 and 0048, and nothing of 0051 (suppliers,
-- pull request 82), so either may be applied first.
--
-- Two of the four rules need the database:
--   - rule 2: an authorised bill skips a new payee's 24-hour wait once the
--     owner says yes to the bank's name, with a fresh sign-in. The yes is
--     kept with the terms, and each payment made on them names who gave it;
--   - rule 3: a bill above its approved amount is not paid until an owner
--     allows that one date. That uses 0048's yes past a limit, which now
--     covers one amount: a higher one asks again.
-- The other two (a Claude check that can't answer, and the first payment to
-- a payee) are the engine's and change nothing here.
--
-- Safe to apply before the code that uses it: every new column may be null.

-- 1. The owner's yes to the bank's name (rule 2).
alter table public.repeating_payment_terms
  add column payee_confirmed_name text
    check (char_length(btrim(payee_confirmed_name)) between 1 and 100),
  add column payee_confirmed_by uuid references auth.users (id),
  -- When they had last signed in, from their token: the proof the API checked.
  add column payee_signed_in_at timestamptz,
  add constraint repeating_terms_payee_confirmed check (
    (payee_confirmed_name is null) = (payee_confirmed_by is null)
    and (payee_confirmed_by is null) = (payee_signed_in_at is null));

-- Only the owner proposing these terms, only for the name the bank's check
-- returned, and never for bank details that replaced another payee's: those
-- are how a payment gets redirected, so they always wait (ADR 0016 rule 13).
-- 0042's guard already keeps terms from being edited afterwards.
create function app.repeating_terms_confirm_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.payee_confirmed_by is null then
    return new;
  end if;
  if new.payee_confirmed_by <> new.proposed_by then
    raise exception 'the owner who sets it up confirms the payee' using errcode = '42501';
  end if;
  if not exists (select 1 from public.payees p
                 where p.workspace_id = new.workspace_id and p.id = new.payee_id
                   and p.kind = 'bank_account' and p.status <> 'disabled'
                   and p.replaces_payee_id is null
                   and p.verified_name = new.payee_confirmed_name) then
    raise exception 'this payee can''t be confirmed under that name' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function app.repeating_terms_confirm_guard() from public;
create trigger repeating_terms_confirm_guard before insert on public.repeating_payment_terms
  for each row execute function app.repeating_terms_confirm_guard();

-- The payment names who confirmed its payee, so a later decision on it is
-- judged the same way.
alter table public.spend_intents
  add column payee_confirmed_by uuid references auth.users (id),
  add constraint spend_intents_payee_confirmed check (
    payee_confirmed_by is null or standing_approval_minor is not null);

-- It may do so only when it pays a date of terms that owner confirmed, to
-- that same payee. A payment never changes after it is made (0003).
create function app.spend_intents_payee_confirmed_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.payee_confirmed_by is null then
    return new;
  end if;
  if not exists (select 1 from public.repeating_payment_runs r
                 join public.repeating_payment_terms t
                   on t.workspace_id = r.workspace_id and t.id = r.terms_id
                 where r.workspace_id = new.workspace_id
                   and new.idempotency_key like 'repeating:' || r.repeating_id::text || ':'
                         || to_char(r.due_on, 'YYYY-MM-DD') || ':%'
                   and t.payee_id = new.payee_id
                   and t.payee_confirmed_by = new.payee_confirmed_by
                   and r.state in ('upcoming', 'held', 'paying', 'retry_wait')) then
    raise exception 'nobody confirmed this payee for this date' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_payee_confirmed_guard() from public;
create trigger spend_intents_payee_confirmed_guard before insert on public.spend_intents
  for each row execute function app.spend_intents_payee_confirmed_guard();

-- 2. The approved amount joins the limits an owner can pass (rule 3).
alter table public.repeating_payment_runs
  drop constraint repeating_payment_runs_limits_stopping_check,
  drop constraint repeating_payment_runs_pass_limits_check;
alter table public.repeating_payment_runs
  add constraint repeating_payment_runs_limits_stopping_check
    check (limits_stopping <@ array['single_payment_cap', 'period_budget', 'velocity',
      'time_window', 'approval_threshold']),
  add constraint repeating_payment_runs_pass_limits_check
    check (pass_limits <@ array['single_payment_cap', 'period_budget', 'velocity',
      'time_window', 'approval_threshold'] and cardinality(pass_limits) >= 1);
alter table public.spend_intents drop constraint spend_intents_owner_pass_limits_check;
alter table public.spend_intents add constraint spend_intents_owner_pass_limits_check
  check (owner_pass_limits <@ array['single_payment_cap', 'period_budget', 'velocity',
    'time_window', 'approval_threshold'] and cardinality(owner_pass_limits) >= 1);

-- 3. A yes covers the amount the owner saw, and no more. An approver may set
--    a bill's amount for a date, so without this they could raise it after
--    the owner said yes.
create function app.repeating_date_amount(p_run uuid) returns bigint
language sql stable set search_path = ''
as $$
  select coalesce(
    (select d.amount_minor from public.repeating_payment_date_amounts d
      where d.workspace_id = r.workspace_id and d.repeating_id = r.repeating_id
        and d.due_on = r.due_on
      order by d.created_at desc, d.id desc limit 1),
    t.amount_minor)
  from public.repeating_payment_runs r
  join public.repeating_payment_terms t on t.workspace_id = r.workspace_id and t.id = r.terms_id
  where r.id = p_run
$$;
revoke all on function app.repeating_date_amount(uuid) from public;
grant execute on function app.repeating_date_amount(uuid) to ase_app;

alter table public.repeating_payment_runs
  add column pass_amount_minor bigint check (pass_amount_minor between 1 and 1000000000000000);
-- A yes given before today, on a date still open, covers what it would pay now.
update public.repeating_payment_runs r
   set pass_amount_minor = app.repeating_date_amount(r.id)
 where r.pass_by is not null and r.state in ('upcoming', 'held', 'paying', 'retry_wait');

create or replace function app.repeating_runs_pass_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (new.pass_limits, new.pass_by, new.pass_at, new.pass_amount_minor)
       is distinct from (old.pass_limits, old.pass_by, old.pass_at, old.pass_amount_minor)
     and coalesce(current_setting('app.passing_date', true), '') <> 'on' then
    raise exception 'an owner''s yes past a limit is given only through app.pass_repeating_date'
      using errcode = '42501';
  end if;
  return new;
end
$$;

-- As 0048, plus the amount. A second yes adds to the first only while the
-- amount has not gone up; for a higher amount it starts again.
create or replace function app.pass_repeating_date(p_user uuid, p_run uuid)
returns text[]
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r public.repeating_payment_runs%rowtype;
  passed text[];
  amount bigint;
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
  amount := app.repeating_date_amount(r.id);
  passed := array(select distinct l from unnest(
      case when amount <= r.pass_amount_minor then r.pass_limits else '{}'::text[] end
      || r.limits_stopping) l
    order by l);
  perform set_config('app.passing_date', 'on', true);
  update public.repeating_payment_runs
     set pass_limits = passed, pass_by = p_user, pass_at = now(), pass_amount_minor = amount
   where id = r.id;
  perform set_config('app.passing_date', 'off', true);
  update public.repeating_payments set next_run_at = now() where id = r.repeating_id;
  return passed;
end
$$;

-- As 0048, plus: the payment is no larger than the owner said yes to.
create or replace function app.spend_intents_owner_pass_guard() returns trigger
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
                   and new.amount_minor <= r.pass_amount_minor
                   and r.state in ('upcoming', 'held', 'paying', 'retry_wait')) then
    raise exception 'no owner''s yes covers these limits for this date' using errcode = '42501';
  end if;
  return new;
end
$$;
