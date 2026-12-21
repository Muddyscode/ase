-- 0041: a balance a person types in, for runway (Michael, 18 December).
--
-- Àṣẹ can't read a bank balance yet (the bank link is on hold), so the
-- homes show what was paid. A balance anyone who sees the money types in
-- lets the founder home, and every other home, show how long the money
-- lasts at the current pace of spending.
--
-- - One balance per currency counts: the newest one typed. Every earlier
--   one stays, so the history of who typed what and when is kept.
-- - Owners, approvers, payers and finance viewers may type one: the roles
--   that already see the money. Developers don't see it, so they don't
--   type it.
-- - Nothing is ever changed or deleted: a wrong figure is fixed by typing
--   the right one.
-- - The API connects as ase_app and writes it in the person's name; members
--   who see the money may read the rows directly.

create function app.reads_money(ws uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.workspace_id = ws and m.user_id = auth.uid() and m.role <> 'developer'
  )
$$;
revoke all on function app.reads_money(uuid) from public;
grant execute on function app.reads_money(uuid) to authenticated;

create table public.typed_balances (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  currency text not null check (currency in ('NGN', 'USD')),
  -- Zero is a real answer: the account is empty. At most 10^15 minor units.
  amount_minor bigint not null check (amount_minor between 0 and 1000000000000000),
  typed_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);
create index typed_balances_latest_idx
  on public.typed_balances (workspace_id, currency, created_at desc, id desc);

create function app.typed_balances_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.typed_by
      and m.role <> 'developer'
  ) then
    raise exception 'only someone who sees the money can type a balance' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end
$$;
revoke all on function app.typed_balances_check() from public;
create trigger typed_balances_check before insert on public.typed_balances
  for each row execute function app.typed_balances_check();
create trigger typed_balances_append_only before update or delete on public.typed_balances
  for each row execute function app.forbid_change();

alter table public.typed_balances enable row level security;
create policy typed_balances_app on public.typed_balances to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy typed_balances_member_read on public.typed_balances for select to authenticated
  using (app.reads_money(workspace_id));
revoke all on public.typed_balances from anon, authenticated, ase_app;
grant select, insert on public.typed_balances to ase_app;
grant select on public.typed_balances to authenticated;
