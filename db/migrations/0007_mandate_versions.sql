-- 0007: one active mandate per agent, by construction.
--
-- The active mandate of an agent is its highest version, as long as that
-- version is not revoked and its active_from has passed. That definition
-- only gives one answer if versions arrive in order. This trigger makes the
-- database refuse anything else:
--   * the first mandate of an agent is version 1;
--   * each new mandate is exactly the previous version + 1;
--   * a new version cannot start before the version it replaces.
-- Two writers racing for the same next version both pass this check, and
-- unique (agent_id, version) lets only one of them commit.

create function app.mandates_next_version() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  prev record;
begin
  select m.version, m.active_from into prev
  from public.mandates m
  where m.agent_id = new.agent_id
  order by m.version desc
  limit 1;

  if prev is null then
    if new.version <> 1 then
      raise exception 'first mandate of an agent must be version 1, got %', new.version
        using errcode = 'check_violation';
    end if;
  else
    if new.version <> prev.version + 1 then
      raise exception 'next mandate version must be %, got %', prev.version + 1, new.version
        using errcode = 'check_violation';
    end if;
    if new.active_from < prev.active_from then
      raise exception 'a new mandate version cannot start before the one it replaces'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function app.mandates_next_version() from public;

create trigger mandates_next_version
  before insert on public.mandates
  for each row execute function app.mandates_next_version();
