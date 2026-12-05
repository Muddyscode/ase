-- 0009: what the first endpoint needs (ADR 0006, section 2.6).

-- 1. Finding an agent by its key prefix. This is the one query the API makes
--    before it knows the workspace, so RLS (correctly) would show it
--    nothing. Security definer, one prefix in, one row out, ase_app only.
--    It returns the key's hash, never a key: the API compares hashes.
create function app.authenticate_agent(prefix text)
returns table (agent_id uuid, workspace_id uuid, api_key_hash text, status text)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.workspace_id, a.api_key_hash, a.status
  from public.agents a
  where a.key_prefix = prefix
$$;
revoke all on function app.authenticate_agent(text) from public;
grant execute on function app.authenticate_agent(text) to ase_app;

-- 2. An agent with no mandate at all still leaves a record: a blocked
--    intent with no mandate. Only an intent on its way to blocked, or
--    blocked, may lack one.
alter table public.spend_intents alter column mandate_id drop not null;
alter table public.spend_intents add constraint spend_intents_mandate_unless_blocked
  check (mandate_id is not null or status in ('submitted', 'evaluating', 'blocked'));

-- 3. An agent may name a payee id that is not in its workspace: another
--    workspace's, or one that never existed. RLS makes both look the same
--    (not found), and the cross-workspace foreign key rightly refuses to
--    store it as payee_id. The request is still recorded and blocked, with
--    the id it named kept in unknown_payee_id, which has no foreign key and
--    exists only on blocked intents. Found by the Unit 5 API tests.
alter table public.spend_intents add column unknown_payee_id uuid;
do $$
declare
  found text;
begin
  -- 0005 left this check unnamed; find it by what it says, not its name.
  select conname into found from pg_constraint
  where conrelid = 'public.spend_intents'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) = 'CHECK (((rail = ''card''::text) = (payee_id IS NULL)))';
  if found is null then
    raise exception '0009: the card-or-payee check from 0005 was not found';
  end if;
  execute format('alter table public.spend_intents drop constraint %I', found);
end
$$;
alter table public.spend_intents add constraint spend_intents_card_or_payee
  check ((rail = 'card') = (coalesce(payee_id, unknown_payee_id) is null));
alter table public.spend_intents add constraint spend_intents_one_payee
  check (payee_id is null or unknown_payee_id is null);
alter table public.spend_intents add constraint spend_intents_unknown_payee_only_blocked
  check (unknown_payee_id is null or status in ('submitted', 'evaluating', 'blocked'));

-- 4. The API logs in as ase_app itself (ADR 0006, A10), so even its own
--    credentials cannot bypass RLS. No password here: the owner sets it
--    once in the Supabase SQL editor, and it lives only in .env and Vercel.
alter role ase_app login;
