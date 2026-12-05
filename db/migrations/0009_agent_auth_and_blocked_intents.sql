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

-- 3. The API logs in as ase_app itself (ADR 0006, A10), so even its own
--    credentials cannot bypass RLS. No password here: the owner sets it
--    once in the Supabase SQL editor, and it lives only in .env and Vercel.
alter role ase_app login;
