-- 0040: notices written when a payment needs someone (ADR 0016 rule 30,
-- unit 44, Michael's go-ahead on 18 December).
--
-- 0025 made the notices table and each person's switches, and the 18:00
-- summary runs from Supabase Cron (db/ops/daily-summary.sql). Nothing wrote
-- the two notices that should arrive right away. They are written here, in
-- the same transaction that moves the payment, so no worker, API call or
-- schedule can miss one:
--
-- 1. A payment starts waiting for approval: everyone who can give its first
--    answer is told. Owners always. Approvers too, unless the payment is
--    above the single-approver maximum (the owner answers first), and only
--    if it is within their own approval limit. A dollar payment with no
--    locked price yet tells every owner and approver, because nobody knows
--    its naira value until the price is locked. Never the person who
--    prepared it, since they can't approve it.
-- 2. An owner approves the first step of a payment that needs two: the
--    approvers who can give the second answer are told.
-- 3. A payment is blocked by the rules, fails, or needs a look: the owners
--    and the person who prepared it are told.
--
-- Each person's own switches still decide (0025's insert trigger drops a
-- notice they turned off). Sandbox and live workspaces both get them. The
-- text names the amount, who is paid and the task; it never holds a link
-- (rule 31), and the app links the payment by its id.

-- How a payment reads in a notice: "₦3,500.00 to Rider: Emeka O.: fuel".
-- A notice may not hold a link (0025 checks), and a task or merchant can
-- name a site, so any word that looks like an address is left out.
create function app.notice_payment_words(p_intent_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select regexp_replace(
    case i.currency when 'NGN' then '₦' else '$' end
    || to_char(i.amount_minor / 100.0, 'FM999,999,999,999,990.00')
    || ' to ' || coalesce(p.label, i.merchant, 'a payee')
    || ': ' || left(btrim(i.task), 300),
    '\S*(https?:|www\.|://)\S*', '(a web address)', 'gi')
  from public.spend_intents i
  left join public.payees p on p.workspace_id = i.workspace_id and p.id = i.payee_id
  where i.id = p_intent_id
$$;
revoke all on function app.notice_payment_words(uuid) from public;

create function app.notify_on_intent_status() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  naira bigint;
  ladder_max bigint;
  words text;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;

  if new.status = 'awaiting_approval' then
    naira := app.intent_naira_minor(new.id);
    select l.single_approver_max_minor into ladder_max from public.approval_ladders l
    where l.workspace_id = new.workspace_id order by l.version desc limit 1;
    words := app.notice_payment_words(new.id);

    insert into public.notifications (workspace_id, user_id, kind, title, body, intent_id)
    select new.workspace_id, m.user_id, 'approval_waiting',
      'A payment is waiting for your approval', words || '.', new.id
    from public.members m
    where m.workspace_id = new.workspace_id
      and m.user_id is distinct from new.prepared_by
      and (
        m.role = 'owner'
        or (m.role = 'approver' and (
          naira is null
          or ((ladder_max is null or naira <= ladder_max)
              and coalesce(m.approval_limit_minor, 0) >= naira)
        ))
      );

  elsif new.status in ('blocked', 'failed', 'needs_attention') then
    words := app.notice_payment_words(new.id);
    insert into public.notifications (workspace_id, user_id, kind, title, body, intent_id)
    select new.workspace_id, m.user_id, 'payment_problem',
      case new.status
        when 'blocked' then 'Your rules stopped a payment'
        when 'failed' then 'A payment failed'
        else 'A payment needs a look'
      end,
      words || case new.status
        when 'blocked' then '. It did not go out.'
        when 'failed' then '. No money left for it, and any hold was released.'
        else '. Its result is not clear yet, so check it before paying again.'
      end,
      new.id
    from public.members m
    where m.workspace_id = new.workspace_id
      and (m.role = 'owner' or m.user_id = new.prepared_by);
  end if;
  return null;
end
$$;
revoke all on function app.notify_on_intent_status() from public;
create trigger spend_intents_notify after insert or update of status on public.spend_intents
  for each row execute function app.notify_on_intent_status();

-- The second answer of a payment that needs two.
create function app.notify_on_first_approval() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  intent record;
  naira bigint;
  ladder_max bigint;
begin
  if new.step <> 1 or new.answer <> 'approve' then
    return null;
  end if;
  naira := app.intent_naira_minor(new.intent_id);
  select l.single_approver_max_minor into ladder_max from public.approval_ladders l
  where l.workspace_id = new.workspace_id order by l.version desc limit 1;
  if naira is null or ladder_max is null or naira <= ladder_max then
    return null;
  end if;
  select i.prepared_by into intent from public.spend_intents i where i.id = new.intent_id;

  insert into public.notifications (workspace_id, user_id, kind, title, body, intent_id)
  select new.workspace_id, m.user_id, 'approval_waiting',
    'A payment needs the second approval',
    app.notice_payment_words(new.intent_id) || '. An owner approved it first.',
    new.intent_id
  from public.members m
  where m.workspace_id = new.workspace_id
    and m.role in ('owner', 'approver')
    and m.user_id <> new.user_id
    and m.user_id is distinct from intent.prepared_by
    and (m.role = 'owner' or coalesce(m.approval_limit_minor, 0) >= naira);
  return null;
end
$$;
revoke all on function app.notify_on_first_approval() from public;
create trigger approvals_notify after insert on public.approvals
  for each row execute function app.notify_on_first_approval();
