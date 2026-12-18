-- 0039: two rules the database holds more tightly (unit 35, Michael's
-- "do the secure and right thing", 18 December).
--
-- 1. A rule set's start time is judged inside its own currency.
--    0007 made a new mandate version start no earlier than the agent's
--    previous version in any currency. Since unit 34 an agent has one rule
--    set per currency, so a dollar version scheduled for next week made a
--    naira change made today, even a tighter limit, wait until next week,
--    and the looser naira rules kept applying. Version numbers still count
--    across both currencies (one counter per agent, and unique
--    (agent_id, version) still settles two writers racing), but the start
--    time is compared with the previous version in the same currency.

create or replace function app.mandates_next_version() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  prev_version integer;
  prev_start timestamptz;
begin
  select m.version into prev_version
  from public.mandates m
  where m.agent_id = new.agent_id
  order by m.version desc
  limit 1;

  if prev_version is null then
    if new.version <> 1 then
      raise exception 'first mandate of an agent must be version 1, got %', new.version
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.version <> prev_version + 1 then
    raise exception 'next mandate version must be %, got %', prev_version + 1, new.version
      using errcode = 'check_violation';
  end if;

  select m.active_from into prev_start
  from public.mandates m
  where m.agent_id = new.agent_id and m.currency = new.currency
  order by m.version desc
  limit 1;

  if prev_start is not null and new.active_from < prev_start then
    raise exception 'a new mandate version cannot start before the one it replaces'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function app.mandates_next_version() from public;

-- 2. Only an owner or a payer prepares a payment (ADR 0016 rule 5).
--    Approvers approve; preparing is not theirs. The API already refuses
--    them (ADR 0018, 4.5); 0023 still let the database accept one.
--    Payments already prepared are not touched: this runs on insert only.

create or replace function app.spend_intents_preparer() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.prepared_by is not null and not exists (
    select 1 from public.members m
    where m.workspace_id = new.workspace_id and m.user_id = new.prepared_by
      and m.role in ('owner', 'payer')
  ) then
    raise exception 'only an owner or payer of the workspace can prepare a payment'
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function app.spend_intents_preparer() from public;
