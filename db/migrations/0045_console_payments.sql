-- 0045: payments in the console (screen 58, unit 56; Michael's rule of
-- 21 December).
--
-- An operator sees how many payments each workspace has in each state, and
-- a list of payments with their state, rail, time and, for a bank payee,
-- only the last 4 digits of the account. No amount, no payee name, no task.
--
-- To open one payment's amount and payee (name and full account number),
-- the operator types why. The reason goes in admin_actions in the same
-- transaction that reads the payment, so every look at a customer's money
-- is on the record (ADR 0016 rule 47). A look with no reason, or a short
-- one, reads nothing.

-- How a payment's status reads in the console: the same five stages the
-- homes use.
create function app.console_stage(p_status text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_status in ('submitted', 'evaluating', 'awaiting_approval') then 'waiting'
    when p_status in ('approved', 'funding', 'card_issued', 'sending', 'confirming') then 'moving'
    when p_status = 'settled' then 'paid'
    when p_status = 'needs_attention' then 'needs_attention'
    else 'stopped'
  end
$$;
revoke all on function app.console_stage(text) from public;

-- Counts per workspace and stage, for payments made since p_since.
create function app.console_payment_counts(p_operator uuid, p_since timestamptz)
returns table (workspace_id uuid, name text, kind text, waiting bigint, moving bigint,
  paid bigint, stopped bigint, needs_attention bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select w.id, w.name, w.kind,
      count(*) filter (where app.console_stage(i.status) = 'waiting'),
      count(*) filter (where app.console_stage(i.status) = 'moving'),
      count(*) filter (where app.console_stage(i.status) = 'paid'),
      count(*) filter (where app.console_stage(i.status) = 'stopped'),
      count(*) filter (where app.console_stage(i.status) = 'needs_attention')
    from public.spend_intents i
    join public.workspaces w on w.id = i.workspace_id
    where i.created_at >= p_since
    group by w.id, w.name, w.kind
    order by count(*) filter (where app.console_stage(i.status) = 'needs_attention') desc,
      count(*) desc, w.id;
end
$$;
revoke all on function app.console_payment_counts(uuid, timestamptz) from public;
grant execute on function app.console_payment_counts(uuid, timestamptz) to ase_app;

-- The list: newest first, no money and no names. p_workspace and p_stage
-- narrow it.
create function app.console_payments(p_operator uuid, p_workspace uuid, p_stage text,
  p_before_ms bigint, p_before_id uuid, p_limit integer)
returns table (id uuid, workspace_id uuid, workspace_name text, kind text, status text,
  stage text, rail text, created_ms text, account_last4 text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select i.id, w.id, w.name, w.kind, i.status, app.console_stage(i.status), i.rail,
      floor(extract(epoch from i.created_at) * 1000)::bigint::text,
      p.account_last4
    from public.spend_intents i
    join public.workspaces w on w.id = i.workspace_id
    left join public.payees p on p.workspace_id = i.workspace_id and p.id = i.payee_id
    where (p_workspace is null or i.workspace_id = p_workspace)
      and (p_stage is null or app.console_stage(i.status) = p_stage)
      and (p_before_ms is null
        or (date_trunc('milliseconds', i.created_at), i.id)
           < (timestamptz 'epoch' + p_before_ms * interval '1 millisecond', p_before_id))
    order by date_trunc('milliseconds', i.created_at) desc, i.id desc
    limit least(greatest(p_limit, 1), 51);
end
$$;
revoke all on function app.console_payments(uuid, uuid, text, bigint, uuid, integer) from public;
grant execute on function app.console_payments(uuid, uuid, text, bigint, uuid, integer) to ase_app;

-- Open one payment, with a reason the log keeps. Answers the amount and who
-- is paid: a bank payee's name, bank and full account number, a biller and
-- its customer reference, or a card's merchant.
create function app.console_open_payment(p_operator uuid, p_id uuid, p_reason text)
returns table (id uuid, workspace_id uuid, amount_minor text, currency text, rail text,
  payee_kind text, payee_label text, verified_name text, bank_code text,
  account_number text, biller_id text, customer_ref text, merchant text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  ws uuid;
begin
  perform app.require_operator(p_operator);
  if p_reason is null or char_length(btrim(p_reason)) not between 10 and 500 then
    raise exception 'say why you are opening this payment, in 10 to 500 characters'
      using errcode = '22023';
  end if;
  select i.workspace_id into ws from public.spend_intents i where i.id = p_id;
  if ws is null then
    raise exception 'no such payment' using errcode = 'P0002';
  end if;
  insert into public.admin_actions (operator_id, action, target_id, details)
  values (p_operator, 'open_payment', p_id,
    jsonb_build_object('workspace_id', ws, 'reason', btrim(p_reason)));
  return query
    select i.id, i.workspace_id, i.amount_minor::text, i.currency, i.rail,
      p.kind, p.label, p.verified_name, p.bank_code, p.account_number, p.biller_id,
      p.customer_ref, i.merchant
    from public.spend_intents i
    left join public.payees p on p.workspace_id = i.workspace_id and p.id = i.payee_id
    where i.id = p_id;
end
$$;
revoke all on function app.console_open_payment(uuid, uuid, text) from public;
grant execute on function app.console_open_payment(uuid, uuid, text) to ase_app;

create index if not exists spend_intents_created_idx on public.spend_intents (created_at desc, id desc);
