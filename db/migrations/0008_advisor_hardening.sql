-- 0008: fixes from the Supabase advisors after the first apply to ase-dev.
--
-- 1. Pin search_path on the remaining functions. They only use built-ins,
--    which are always found, so an empty search_path changes nothing today
--    and stops a future edit from picking up an object someone planted in
--    another schema.
alter function app.current_workspace() set search_path = '';
alter function app.forbid_change() set search_path = '';
alter function app.allow_only_columns() set search_path = '';
alter function app.mandates_guard() set search_path = '';
alter function app.payees_guard() set search_path = '';
alter function app.fx_quotes_guard() set search_path = '';
alter function app.rail_attempts_guard() set search_path = '';

-- 2. Call auth.uid() once per statement, not once per row. Same rule,
--    written the way the Postgres planner can cache.
alter policy payees_owner_insert on public.payees
  with check (app.is_owner(workspace_id) and added_by = (select auth.uid()));
alter policy decisions_member_insert on public.decisions
  with check (app.is_member(workspace_id) and decided_by = (select auth.uid())::text);
