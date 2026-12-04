-- 0003: the double-entry ledger (ADR 0002). Append-only. Each transaction
-- sums to zero per currency, checked when the database transaction commits.

create table public.ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  kind text not null check (kind in ('wallet', 'hold', 'issuer_float', 'fx_clearing', 'fees')),
  currency text not null check (currency in ('NGN', 'USD')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id, currency)
);

create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  txn_id uuid not null,
  account_id uuid not null,
  amount_minor bigint not null check (amount_minor <> 0),
  currency text not null check (currency in ('NGN', 'USD')),
  created_at timestamptz not null default now(),
  -- Same workspace and same currency as the account, by construction.
  foreign key (workspace_id, account_id, currency)
    references public.ledger_accounts (workspace_id, id, currency)
);
create index ledger_entries_account_idx on public.ledger_entries (account_id, created_at);
create index ledger_entries_txn_idx on public.ledger_entries (txn_id);

-- Runs at commit (deferred), once per inserted row: by then every line of
-- the transaction is in, so a half-written transaction is never judged.
-- Security definer so the check sees every line of the transaction, not
-- only the rows RLS lets the current role see.
create function app.ledger_txn_balances() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from public.ledger_entries e
    where e.txn_id = new.txn_id
    group by e.currency
    having sum(e.amount_minor) <> 0
  ) then
    raise exception 'ledger transaction % does not sum to zero', new.txn_id
      using errcode = '23514';
  end if;
  if (select count(distinct e.workspace_id) from public.ledger_entries e
      where e.txn_id = new.txn_id) > 1 then
    raise exception 'ledger transaction % spans workspaces', new.txn_id using errcode = '23514';
  end if;
  return null;
end
$$;

create constraint trigger ledger_entries_balanced
  after insert on public.ledger_entries
  deferrable initially deferred
  for each row execute function app.ledger_txn_balances();

create trigger ledger_entries_append_only before update or delete on public.ledger_entries
  for each row execute function app.forbid_change();
create trigger ledger_accounts_append_only before update or delete on public.ledger_accounts
  for each row execute function app.forbid_change();

alter table public.ledger_accounts enable row level security;
alter table public.ledger_entries enable row level security;

create policy ledger_accounts_app on public.ledger_accounts to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy ledger_accounts_member_read on public.ledger_accounts for select to authenticated
  using (app.is_member(workspace_id));
create policy ledger_entries_app on public.ledger_entries to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy ledger_entries_member_read on public.ledger_entries for select to authenticated
  using (app.is_member(workspace_id));
