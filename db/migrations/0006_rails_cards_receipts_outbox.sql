-- 0006: rail attempts, cards, card authorisations, receipts, outbox, and
-- every table grant in one place.

create table public.rail_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  rail text not null check (rail in ('card', 'transfer', 'bill')),
  provider_id text not null check (provider_id ~ '^[a-z0-9_-]{1,64}$'),
  attempt_no integer not null check (attempt_no >= 1),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  -- Three states, because "I don't know" is the dangerous one (ADR 0004, 2.5).
  status text not null check (status in ('succeeded', 'failed', 'unknown')),
  provider_ref text check (char_length(provider_ref) <= 255),
  error text check (char_length(error) <= 1000),
  latency_ms integer check (latency_ms >= 0),
  created_at timestamptz not null default now(),
  unique (intent_id, attempt_no),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id)
);

-- Only an unknown outcome may be resolved, once; nothing else changes.
create function app.rail_attempts_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on rail_attempts is not allowed' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - array['status', 'provider_ref', 'error', 'latency_ms'])
     is distinct from (to_jsonb(old) - array['status', 'provider_ref', 'error', 'latency_ms']) then
    raise exception 'on rail_attempts, only the outcome may change' using errcode = 'P0001';
  end if;
  if old.status <> 'unknown' then
    raise exception 'a % rail attempt is final', old.status using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger rail_attempts_guard before update or delete on public.rail_attempts
  for each row execute function app.rail_attempts_guard();

create table public.cards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  mandate_id uuid not null,
  issuer_id text not null check (issuer_id ~ '^[a-z0-9_-]{1,64}$'),
  issuer_card_ref text not null check (char_length(issuer_card_ref) between 1 and 255),
  -- Never the full card number: there is no column that could hold one.
  last4 text not null check (last4 ~ '^[0-9]{4}$'),
  kind text not null check (kind in ('single_use', 'recurring')),
  merchant text not null check (char_length(merchant) between 1 and 253),
  limit_minor bigint not null check (limit_minor > 0), -- cents
  period_cap_minor bigint check (period_cap_minor > 0),
  status text not null default 'active' check (status in ('active', 'frozen', 'closed')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (issuer_id, issuer_card_ref),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  foreign key (workspace_id, mandate_id) references public.mandates (workspace_id, id),
  check ((kind = 'recurring') = (period_cap_minor is not null))
);
-- At most one live single-use card per intent: a failover that also
-- produced a card on the first issuer cannot leave two active.
create unique index cards_one_live_single_use_idx on public.cards (intent_id)
  where kind = 'single_use' and status = 'active';

create trigger cards_guard before update or delete on public.cards
  for each row execute function app.allow_only_columns('status', 'expires_at');

create table public.card_authorisations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  card_id uuid not null,
  intent_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency = 'USD'),
  outcome text not null check (outcome in ('approve', 'decline')),
  decided_at timestamptz not null default now(),
  foreign key (workspace_id, card_id) references public.cards (workspace_id, id),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id)
);
create index card_authorisations_card_idx on public.card_authorisations (card_id, decided_at);

create trigger card_authorisations_append_only before update or delete
  on public.card_authorisations for each row execute function app.forbid_change();

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null unique,
  seq bigint not null check (seq >= 1),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  prev_hash text check (prev_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique (workspace_id, seq),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  -- The first receipt has no predecessor; every later one names it.
  check ((seq = 1) = (prev_hash is null))
);

create trigger receipts_append_only before update or delete on public.receipts
  for each row execute function app.forbid_change();

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  kind text not null check (kind ~ '^[a-z_]{1,64}$'),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'dead')),
  run_after timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  created_at timestamptz not null default now()
);
create index outbox_due_idx on public.outbox (status, run_after);

create trigger outbox_guard before update or delete on public.outbox
  for each row execute function app.allow_only_columns('status', 'run_after', 'attempts');

alter table public.rail_attempts enable row level security;
alter table public.cards enable row level security;
alter table public.card_authorisations enable row level security;
alter table public.receipts enable row level security;
alter table public.outbox enable row level security;

create policy rail_attempts_app on public.rail_attempts to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy rail_attempts_member_read on public.rail_attempts for select to authenticated
  using (app.is_member(workspace_id));
create policy cards_app on public.cards to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy cards_member_read on public.cards for select to authenticated
  using (app.is_member(workspace_id));
create policy card_authorisations_app on public.card_authorisations to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy card_authorisations_member_read on public.card_authorisations for select
  to authenticated using (app.is_member(workspace_id));
create policy receipts_app on public.receipts to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy receipts_member_read on public.receipts for select to authenticated
  using (app.is_member(workspace_id));
-- The outbox is the worker's: no member policy at all.
create policy outbox_app on public.outbox to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());

-- Grants. RLS decides which rows; grants decide which commands and columns.
-- Supabase gives anon and authenticated broad default grants on new tables
-- in public, so start from nothing and add back only what is needed.
revoke all on all tables in schema public from anon, authenticated, ase_app;

grant select, insert on all tables in schema public to ase_app;
grant update (name, status) on public.agents to ase_app;
grant update (revoked_at) on public.mandates to ase_app;
grant update (status) on public.payees to ase_app;
grant update (status) on public.spend_intents to ase_app;
grant update (locked_at) on public.fx_quotes to ase_app;
grant update (status, provider_ref, error, latency_ms) on public.rail_attempts to ase_app;
grant update (status, expires_at) on public.cards to ase_app;
grant update (status, run_after, attempts) on public.outbox to ase_app;
grant update (name, fx_tolerance_bps, payee_cooling_off_minutes) on public.workspaces to ase_app;

grant select on
  public.workspaces, public.members, public.agents, public.ledger_accounts,
  public.ledger_entries, public.mandates, public.spend_intents, public.decisions,
  public.fx_quotes, public.rail_attempts, public.cards, public.card_authorisations,
  public.receipts
to authenticated;
-- Payees: every column except the full account number (owners use
-- app.payee_account_number).
grant select (
  id, workspace_id, kind, label, tags, bank_code, account_last4, verified_name,
  biller_id, customer_ref, status, active_from, added_by, created_at
) on public.payees to authenticated;
grant insert (
  workspace_id, kind, label, tags, bank_code, account_number, verified_name,
  biller_id, customer_ref, added_by
) on public.payees to authenticated;
grant update (status) on public.payees to authenticated;
grant insert on public.members, public.mandates, public.decisions to authenticated;
grant update (revoked_at) on public.mandates to authenticated;
grant update (name, status) on public.agents to authenticated;
-- No delete for anyone. anon gets nothing.
