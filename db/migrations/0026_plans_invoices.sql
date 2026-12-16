-- 0026: plans, the fee per payment and monthly invoices (ADR 0016 rules 32
-- to 38; ADR 0017, 0026). Billing itself goes through a port in
-- packages/application; until Bachs is confirmed its adapter charges nothing.

-- 1. When a payment was paid. Invoices count payments by the month they
--    settled in, so the first settle time is kept on the intent. Nobody sets
--    it by hand: a trigger writes it when the status first becomes settled.
alter table public.spend_intents add column settled_at timestamptz;

create or replace function app.spend_intents_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on spend_intents is not allowed' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - 'status' - 'settled_at') is distinct from
     (to_jsonb(old) - 'status' - 'settled_at') then
    raise exception 'a spend intent is immutable once submitted; only status changes'
      using errcode = 'P0001';
  end if;
  if new.status is distinct from old.status and not exists (
    select 1 from app.intent_transitions t
    where t.from_status = old.status and t.to_status = new.status
  ) then
    raise exception 'spend intent cannot go from % to %', old.status, new.status
      using errcode = 'P0001';
  end if;
  return new;
end
$$;

-- Payments already settled before this migration have no better time on
-- record than when they were asked for.
update public.spend_intents set settled_at = created_at where status = 'settled';

-- Named after spend_intents_guard so it fires after it (triggers of one
-- kind fire in name order).
create function app.spend_intents_settled_at() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.settled_at := case when new.status = 'settled' then now() end;
  elsif new.status = 'settled' and old.status is distinct from 'settled' then
    new.settled_at := coalesce(old.settled_at, now());
  else
    new.settled_at := old.settled_at;
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_settled_at() from public;
create trigger spend_intents_settled_at before insert or update on public.spend_intents
  for each row execute function app.spend_intents_settled_at();
create index spend_intents_settled_at_idx on public.spend_intents (workspace_id, settled_at)
  where settled_at is not null;
grant select (settled_at) on public.spend_intents to authenticated;

-- 2. Plans: one per kind of workspace (rule 32). Prices live here, so
--    changing them needs no code (rule 33). Anyone may read them: the
--    pricing page shows them.
create table public.plans (
  audience text primary key check (audience in ('household', 'founder', 'business')),
  monthly_price_minor bigint not null check (monthly_price_minor >= 0),
  -- A flat amount, never a percentage of the payment (rule 35).
  per_payment_fee_minor bigint not null check (per_payment_fee_minor >= 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  updated_at timestamptz not null default now()
);
insert into public.plans (audience, monthly_price_minor, per_payment_fee_minor) values
  ('household', 0, 5000),
  ('founder', 1500000, 5000),
  ('business', 4500000, 5000);
create trigger plans_no_delete before delete on public.plans
  for each row execute function app.forbid_change();
alter table public.plans enable row level security;
revoke all on public.plans from anon, authenticated, ase_app;
create policy plans_read on public.plans for select to anon, authenticated, ase_app using (true);
grant select on public.plans to anon, authenticated, ase_app;

-- Every price change, kept for good.
create table public.plan_changes (
  id uuid primary key default gen_random_uuid(),
  audience text not null references public.plans (audience),
  operator_id uuid not null references auth.users (id),
  monthly_price_minor_before bigint not null,
  monthly_price_minor_after bigint not null,
  per_payment_fee_minor_before bigint not null,
  per_payment_fee_minor_after bigint not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  created_at timestamptz not null default now()
);
create trigger plan_changes_append_only before update or delete on public.plan_changes
  for each row execute function app.forbid_change();
alter table public.plan_changes enable row level security;
revoke all on public.plan_changes from anon, authenticated, ase_app;

-- The console's only way to change a price. Takes effect on the next
-- invoice; invoices already made keep the price they were made with.
create function app.admin_set_plan(p_operator_id uuid, p_audience text,
  p_monthly_price_minor bigint, p_per_payment_fee_minor bigint, p_reason text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  before_plan public.plans;
begin
  perform app.require_operator(p_operator_id);
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  select * into before_plan from public.plans p where p.audience = p_audience for update;
  if not found then
    raise exception 'no such plan' using errcode = 'P0002';
  end if;
  update public.plans
    set monthly_price_minor = p_monthly_price_minor,
        per_payment_fee_minor = p_per_payment_fee_minor,
        updated_at = now()
  where audience = p_audience;
  insert into public.plan_changes (audience, operator_id, monthly_price_minor_before,
    monthly_price_minor_after, per_payment_fee_minor_before, per_payment_fee_minor_after, reason)
  values (p_audience, p_operator_id, before_plan.monthly_price_minor, p_monthly_price_minor,
          before_plan.per_payment_fee_minor, p_per_payment_fee_minor, btrim(p_reason));
  insert into public.admin_actions (operator_id, action, details)
  values (p_operator_id, 'set_plan', jsonb_build_object(
    'audience', p_audience,
    'monthly_price_minor', p_monthly_price_minor,
    'per_payment_fee_minor', p_per_payment_fee_minor,
    'reason', btrim(p_reason)));
end
$$;
revoke all on function app.admin_set_plan(uuid, text, bigint, bigint, text) from public;
grant execute on function app.admin_set_plan(uuid, text, bigint, bigint, text) to ase_app;

-- 3. Invoices: one per live workspace and month (rules 34, 36, 37). The
--    numbers are copied in when the invoice is made, so a later price
--    change never alters an old invoice.
create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  -- The first day of the month billed.
  period date not null check (extract(day from period) = 1),
  plan_audience text not null references public.plans (audience),
  monthly_price_minor bigint not null check (monthly_price_minor >= 0),
  per_payment_fee_minor bigint not null check (per_payment_fee_minor >= 0),
  settled_payments integer not null check (settled_payments >= 0),
  fees_minor bigint not null check (fees_minor >= 0),
  total_minor bigint not null check (total_minor > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'draft' check (status in ('draft', 'issued', 'paid', 'void')),
  -- The billing provider's reference once it has the invoice. Empty until
  -- Bachs is wired in (rule 38).
  external_ref text check (external_ref is null or char_length(external_ref) between 1 and 200),
  created_at timestamptz not null default now(),
  issued_at timestamptz,
  paid_at timestamptz,
  unique (workspace_id, period),
  unique (workspace_id, id),
  check (fees_minor = settled_payments * per_payment_fee_minor),
  check (total_minor = monthly_price_minor + fees_minor),
  check ((status in ('issued', 'paid')) = (issued_at is not null) or status = 'void'),
  check ((status = 'paid') = (paid_at is not null))
);
create index invoices_workspace_idx on public.invoices (workspace_id, period desc);

-- Only the status moves, forward: draft to issued or void, issued to paid
-- or void. Paid and void are final. The reference is set once.
create function app.invoices_rules() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status in ('issued', 'void'))
            or (old.status = 'issued' and new.status in ('paid', 'void'))) then
      raise exception 'an invoice cannot go from % to %', old.status, new.status
        using errcode = 'P0001';
    end if;
    if new.status = 'issued' then
      new.issued_at := now();
    elsif new.status = 'paid' then
      new.paid_at := now();
    end if;
  else
    new.issued_at := old.issued_at;
    new.paid_at := old.paid_at;
  end if;
  if old.external_ref is not null and new.external_ref is distinct from old.external_ref then
    raise exception 'an invoice keeps its billing reference' using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.invoices_rules() from public;
create trigger invoices_columns before update or delete on public.invoices
  for each row execute function app.allow_only_columns(
    'status', 'external_ref', 'issued_at', 'paid_at');
create trigger invoices_rules before update on public.invoices
  for each row execute function app.invoices_rules();

alter table public.invoices enable row level security;
revoke all on public.invoices from anon, authenticated, ase_app;
create policy invoices_app on public.invoices to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
-- Owners and finance viewers see their workspace's invoices.
create policy invoices_member_read on public.invoices for select to authenticated
  using (exists (select 1 from public.members m
                 where m.workspace_id = invoices.workspace_id and m.user_id = auth.uid()
                   and m.role in ('owner', 'finance_viewer')));
grant select on public.invoices to ase_app, authenticated;
grant update (status, external_ref) on public.invoices to ase_app;

-- 4. Make last month's invoices. Run by a Supabase Cron job on the 1st
--    (db/ops/monthly-invoices.sql). Safe to run twice. Live workspaces with
--    a chosen audience only; a month that comes to ₦0 makes no invoice.
create function app.make_invoices(p_period date) returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  month_start timestamptz;
  written integer;
begin
  if p_period is null or extract(day from p_period) <> 1 then
    raise exception 'the period is the first day of a month' using errcode = '22023';
  end if;
  month_start := (p_period::timestamp) at time zone 'Africa/Lagos';
  with billed as (
    select w.id as workspace_id, p.audience, p.monthly_price_minor, p.per_payment_fee_minor,
      (select count(*) from public.spend_intents i
       where i.workspace_id = w.id and i.status = 'settled'
         and i.settled_at >= month_start
         and i.settled_at < month_start + interval '1 month')::integer as settled_payments
    from public.workspaces w
    join public.plans p on p.audience = w.audience
    where w.kind = 'live'
  ), inserted as (
    insert into public.invoices (workspace_id, period, plan_audience, monthly_price_minor,
      per_payment_fee_minor, settled_payments, fees_minor, total_minor)
    select b.workspace_id, p_period, b.audience, b.monthly_price_minor, b.per_payment_fee_minor,
      b.settled_payments, b.settled_payments * b.per_payment_fee_minor,
      b.monthly_price_minor + b.settled_payments * b.per_payment_fee_minor
    from billed b
    where b.monthly_price_minor + b.settled_payments * b.per_payment_fee_minor > 0
    on conflict (workspace_id, period) do nothing
    returning 1
  )
  select count(*) into written from inserted;
  return written;
end
$$;
revoke all on function app.make_invoices(date) from public;
