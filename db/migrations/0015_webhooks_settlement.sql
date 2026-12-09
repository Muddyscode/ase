-- 0015: webhooks and settlement (ADR 0010, section 2.9).
--
-- A provider may send the same webhook many times, and a worker may run the
-- same job again after a crash. Three walls keep each effect on money to
-- one: webhook_events (one row per provider event), settlement_events (one
-- row per effect on money) and the intent status guard (0005).

-- 1. New intent moves (ADR 0010, 2.5): a capture over the card's dollars,
-- or none 7 days after approval, and refunds above the captures or a second
-- capture, go to a person. The domain's list must match (a test compares).
insert into app.intent_transitions (from_status, to_status) values
  ('card_issued', 'needs_attention'),
  ('settled', 'needs_attention');

-- 2. Webhooks. Rows arrive only through app.record_webhook, after the API
-- has checked the signature. The raw body is kept for audit, sandbox data
-- only (ADR 0010, A11).
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null check (provider_id ~ '^[a-z0-9_-]{1,64}$'),
  rail text not null check (rail in ('card', 'transfer', 'bill')),
  event_key text not null check (char_length(event_key) between 1 and 255),
  -- Null until the event is matched to a payment.
  workspace_id uuid references public.workspaces (id),
  -- Null when the signed body could not be read.
  kind text check (kind in ('payout_update', 'card_capture', 'card_refund', 'card_closed')),
  reference text check (char_length(reference) between 1 and 255),
  card_ref text check (char_length(card_ref) between 1 and 255),
  amount_minor bigint check (amount_minor > 0),
  currency text check (currency in ('NGN', 'USD')),
  signature_ok boolean not null,
  state text not null default 'queued'
    check (state in ('queued', 'applied', 'unmatched', 'unreadable')),
  raw_body text not null check (octet_length(raw_body) <= 65536),
  received_at timestamptz not null default now(),
  unique (provider_id, event_key),
  check ((state = 'unreadable') = (kind is null)),
  check ((amount_minor is null) = (currency is null))
);
create index webhook_events_unmatched_idx on public.webhook_events (received_at)
  where state = 'queued' and workspace_id is null;

-- The body never changes. A workspace is set once; the state moves only
-- out of `queued`.
create function app.webhook_events_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on webhook_events is not allowed' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - array['state', 'workspace_id'])
     is distinct from (to_jsonb(old) - array['state', 'workspace_id']) then
    raise exception 'on webhook_events, only state and workspace may change' using errcode = 'P0001';
  end if;
  if new.workspace_id is distinct from old.workspace_id and old.workspace_id is not null then
    raise exception 'a matched webhook keeps its workspace' using errcode = 'P0001';
  end if;
  if new.state is distinct from old.state and old.state <> 'queued' then
    raise exception 'a % webhook is final', old.state using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger webhook_events_guard before update or delete on public.webhook_events
  for each row execute function app.webhook_events_guard();

alter table public.webhook_events enable row level security;
create policy webhook_events_app on public.webhook_events to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy webhook_events_member_read on public.webhook_events for select
  to authenticated using (app.is_member(workspace_id));
revoke all on public.webhook_events from anon, authenticated, ase_app;
grant select on public.webhook_events to ase_app, authenticated;
grant update (state) on public.webhook_events to ase_app;

-- 3. Effects on money: one row per effect, written in the same transaction
-- as its ledger posting and status change. A second delivery, a job run
-- again, or a webhook and a re-query arriving together hit a unique index
-- and post nothing.
create table public.settlement_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  kind text not null check (kind in (
    'card_capture', 'card_void', 'card_refund',
    'payout_settled', 'payout_failed', 'payout_fee', 'payout_reversed')),
  issuer_id text check (issuer_id ~ '^[a-z0-9_-]{1,64}$'),
  provider_event_key text check (char_length(provider_event_key) between 1 and 255),
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null check (currency in ('NGN', 'USD')),
  -- The ledger transaction this effect posted.
  txn_id uuid not null unique,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  check ((kind in ('card_capture', 'card_refund'))
    = (issuer_id is not null and provider_event_key is not null))
);
create unique index settlement_events_card_event_idx
  on public.settlement_events (issuer_id, provider_event_key)
  where kind in ('card_capture', 'card_refund');
create unique index settlement_events_once_per_intent_idx
  on public.settlement_events (intent_id, kind)
  where kind in ('card_void', 'payout_settled', 'payout_failed', 'payout_fee', 'payout_reversed');
-- A single-use card is captured at most once (ADR 0010, A2).
create unique index settlement_events_one_capture_idx
  on public.settlement_events (intent_id) where kind = 'card_capture';

create trigger settlement_events_append_only before update or delete on public.settlement_events
  for each row execute function app.forbid_change();

-- A settlement row commits only together with its ledger transaction.
create function app.settlement_has_posting() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.ledger_entries e
    where e.txn_id = new.txn_id and e.workspace_id = new.workspace_id
  ) then
    raise exception 'settlement event % has no ledger transaction', new.id using errcode = '23514';
  end if;
  return null;
end
$$;
create constraint trigger settlement_events_has_posting
  after insert on public.settlement_events
  deferrable initially deferred
  for each row execute function app.settlement_has_posting();

alter table public.settlement_events enable row level security;
create policy settlement_events_app on public.settlement_events to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy settlement_events_member_read on public.settlement_events for select
  to authenticated using (app.is_member(workspace_id));
revoke all on public.settlement_events from anon, authenticated, ase_app;
grant select, insert on public.settlement_events to ase_app;
grant select on public.settlement_events to authenticated;

-- 4. Card authorisations over HTTP: the issuer's request id makes a replay
-- return the answer already given, never a second decision.
alter table public.card_authorisations
  add column issuer_request_id text check (char_length(issuer_request_id) between 1 and 255),
  add column decline_reason text check (decline_reason ~ '^[a-z_]{1,64}$'),
  add constraint card_authorisations_reason_only_on_decline
    check (outcome = 'decline' or decline_reason is null);
create unique index card_authorisations_request_idx
  on public.card_authorisations (card_id, issuer_request_id)
  where issuer_request_id is not null;

-- 5. Which workspace an event belongs to. A webhook carries no workspace
-- id; our reference or the issuer's card reference leads to it. Returns the
-- workspace id and nothing else.
create function app.rail_workspace(
  p_provider text, p_rail text, p_reference text, p_card_ref text
) returns uuid
language sql stable security definer set search_path = ''
as $$
  select case
    when p_rail = 'card' then (
      select c.workspace_id from public.cards c
      where c.issuer_id = p_provider and c.issuer_card_ref = p_card_ref)
    else (
      -- Our references are unique; if two workspaces ever shared one, it matches neither.
      select case when count(distinct a.workspace_id) = 1
                  then (array_agg(a.workspace_id))[1] end
      from public.rail_attempts a
      where a.provider_id = p_provider and a.rail = p_rail and a.idempotency_key = p_reference)
  end
$$;

-- Store a verified webhook once, and queue its work only the first time
-- (the first wall). Returns the row and whether it is new.
create function app.record_webhook(
  p_provider text, p_rail text, p_event_key text, p_kind text, p_reference text,
  p_card_ref text, p_amount_minor bigint, p_currency text, p_raw text
) returns table (id uuid, is_new boolean, workspace_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_ws uuid;
begin
  if p_kind is not null then
    v_ws := app.rail_workspace(p_provider, p_rail, p_reference, p_card_ref);
  end if;
  insert into public.webhook_events as w (provider_id, rail, event_key, workspace_id, kind,
    reference, card_ref, amount_minor, currency, signature_ok, state, raw_body)
  values (p_provider, p_rail, p_event_key, v_ws, p_kind, p_reference, p_card_ref,
    p_amount_minor, p_currency, true,
    case when p_kind is null then 'unreadable' else 'queued' end, p_raw)
  on conflict (provider_id, event_key) do nothing
  returning w.id into v_id;
  if v_id is null then
    return query
      select w.id, false, w.workspace_id from public.webhook_events w
      where w.provider_id = p_provider and w.event_key = p_event_key;
    return;
  end if;
  if v_ws is not null then
    insert into public.outbox (workspace_id, kind, payload)
    values (v_ws, 'apply_webhook', jsonb_build_object('webhook_id', v_id));
  end if;
  return query select v_id, true, v_ws;
end
$$;

-- A webhook can arrive before our own commit. The worker calls this each
-- tick: it matches what it now can and gives up after an hour.
create function app.match_webhooks(p_now timestamptz)
returns table (matched integer, unmatched integer)
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_ws uuid;
  n_matched integer := 0;
  n_unmatched integer := 0;
begin
  for r in
    select w.id, w.provider_id, w.rail, w.reference, w.card_ref, w.received_at
    from public.webhook_events w
    where w.state = 'queued' and w.workspace_id is null
    order by w.received_at
    limit 100
    for update skip locked
  loop
    v_ws := app.rail_workspace(r.provider_id, r.rail, r.reference, r.card_ref);
    if v_ws is not null then
      update public.webhook_events set workspace_id = v_ws where id = r.id;
      insert into public.outbox (workspace_id, kind, payload)
      values (v_ws, 'apply_webhook', jsonb_build_object('webhook_id', r.id));
      n_matched := n_matched + 1;
    elsif r.received_at < p_now - interval '1 hour' then
      update public.webhook_events set state = 'unmatched' where id = r.id;
      n_unmatched := n_unmatched + 1;
    end if;
  end loop;
  return query select n_matched, n_unmatched;
end
$$;

revoke all on function app.rail_workspace(text, text, text, text),
  app.record_webhook(text, text, text, text, text, text, bigint, text, text),
  app.match_webhooks(timestamptz) from public;
grant execute on function app.rail_workspace(text, text, text, text),
  app.record_webhook(text, text, text, text, text, text, bigint, text, text),
  app.match_webhooks(timestamptz) to ase_app;
