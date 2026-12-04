-- 0005: spend intents, decisions and FX quotes.

create table public.spend_intents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  agent_id uuid not null,
  mandate_id uuid not null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  -- SHA-256 of the canonical request body: the same key with a different
  -- body is a client bug, and Unit 5 refuses it.
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  rail text not null check (rail in ('card', 'transfer', 'bill')),
  origin text not null default 'agent' check (origin in ('agent', 'merchant_initiated')),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency in ('NGN', 'USD')),
  merchant text check (char_length(merchant) between 1 and 253),
  payee_id uuid,
  task text not null check (char_length(btrim(task)) between 1 and 1000),
  reason text not null check (char_length(btrim(reason)) between 1 and 1000),
  status text not null default 'submitted' check (status in (
    'submitted', 'evaluating', 'blocked', 'awaiting_approval', 'approved', 'rejected',
    'expired', 'funding', 'card_issued', 'sending', 'confirming', 'needs_attention',
    'settled', 'failed', 'voided'
  )),
  created_at timestamptz not null default now(),
  unique (agent_id, idempotency_key),
  unique (workspace_id, id),
  foreign key (workspace_id, agent_id) references public.agents (workspace_id, id),
  foreign key (workspace_id, mandate_id) references public.mandates (workspace_id, id),
  foreign key (workspace_id, payee_id) references public.payees (workspace_id, id),
  -- Cards name a merchant; transfers and bills name a saved payee. Never both.
  check ((rail = 'card') = (merchant is not null)),
  check ((rail = 'card') = (payee_id is null)),
  -- Cards are dollar cards; transfers and bills move naira.
  check ((rail = 'card') = (currency = 'USD')),
  -- Only a card's issuer asks on a merchant's behalf (recurring cards).
  check (origin = 'agent' or rail = 'card')
);
create index spend_intents_inbox_idx on public.spend_intents (workspace_id, status, created_at desc);
create index spend_intents_agent_recent_idx on public.spend_intents (agent_id, created_at desc);

-- The lifecycle (blueprint section 3, ADR 0004 section 2.8). One row per
-- allowed move. Unit 5's domain model must match this table; a test there
-- will compare them.
create table app.intent_transitions (
  from_status text not null,
  to_status text not null,
  primary key (from_status, to_status)
);
insert into app.intent_transitions (from_status, to_status) values
  ('submitted', 'evaluating'),
  ('evaluating', 'blocked'),
  ('evaluating', 'awaiting_approval'),
  ('evaluating', 'approved'),
  ('awaiting_approval', 'approved'),
  ('awaiting_approval', 'rejected'),
  ('awaiting_approval', 'expired'),
  ('approved', 'funding'),
  ('funding', 'card_issued'),
  ('funding', 'sending'),
  ('funding', 'settled'),   -- a recurring card's charge, captured
  ('funding', 'voided'),    -- a recurring card's charge, never captured
  ('funding', 'failed'),
  ('card_issued', 'settled'),
  ('card_issued', 'voided'),
  ('sending', 'settled'),
  ('sending', 'failed'),
  ('sending', 'confirming'),
  ('confirming', 'settled'),
  ('confirming', 'failed'),
  ('confirming', 'needs_attention'),
  ('needs_attention', 'settled'),
  ('needs_attention', 'failed');

create function app.spend_intents_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on spend_intents is not allowed' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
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
create trigger spend_intents_guard before update or delete on public.spend_intents
  for each row execute function app.spend_intents_guard();

create table public.decisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  outcome text not null check (outcome in ('approve', 'review', 'block')),
  -- Every rule that ran, with its code and reason (ADR 0003, section 2.5).
  checks jsonb not null check (jsonb_typeof(checks) = 'array'),
  -- 'engine', or the member's user id for a human decision.
  decided_by text not null check (decided_by = 'engine' or decided_by ~ '^[0-9a-f-]{36}$'),
  reason text check (char_length(reason) <= 1000),
  decided_at timestamptz not null default now(),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id)
);
create index decisions_intent_idx on public.decisions (intent_id, decided_at);

create table public.fx_quotes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  intent_id uuid not null,
  -- Kobo per dollar, times 1,000,000: whole numbers only.
  rate_micro bigint not null check (rate_micro > 0),
  sell_minor bigint not null check (sell_minor > 0), -- kobo
  buy_minor bigint not null check (buy_minor > 0),   -- cents
  expires_at timestamptz not null,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  check (locked_at is null or locked_at <= expires_at)
);
create index fx_quotes_intent_idx on public.fx_quotes (intent_id);

create trigger decisions_append_only before update or delete on public.decisions
  for each row execute function app.forbid_change();

-- A quote is locked once, on approval; nothing else ever changes.
create function app.fx_quotes_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DELETE on fx_quotes is not allowed' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - 'locked_at') is distinct from (to_jsonb(old) - 'locked_at')
     or old.locked_at is not null then
    raise exception 'an FX quote only changes once, when it is locked' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger fx_quotes_guard before update or delete on public.fx_quotes
  for each row execute function app.fx_quotes_guard();

alter table public.spend_intents enable row level security;
alter table public.decisions enable row level security;
alter table public.fx_quotes enable row level security;

create policy spend_intents_app on public.spend_intents to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy spend_intents_member_read on public.spend_intents for select to authenticated
  using (app.is_member(workspace_id));

create policy decisions_app on public.decisions to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy decisions_member_read on public.decisions for select to authenticated
  using (app.is_member(workspace_id));
-- An approver or owner records their own decision, never someone else's.
create policy decisions_member_insert on public.decisions for insert to authenticated
  with check (app.is_member(workspace_id) and decided_by = auth.uid()::text);

create policy fx_quotes_app on public.fx_quotes to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy fx_quotes_member_read on public.fx_quotes for select to authenticated
  using (app.is_member(workspace_id));
