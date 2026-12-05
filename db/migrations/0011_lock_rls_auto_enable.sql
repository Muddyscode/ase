-- 0011: stop outside callers reaching public.rls_auto_enable().
--
-- Supabase adds this function to some projects, with an event trigger
-- (ensure_rls) that switches on row-level security for every new table in
-- public. That is a useful safety net, so it stays. But it is security
-- definer and executable by anon and authenticated through the REST API
-- (/rest/v1/rpc/rls_auto_enable), which the security advisor flags.
--
-- Revoking EXECUTE does not stop the event trigger: Postgres does not check
-- EXECUTE when an event trigger fires (checked on a local Postgres 16 before
-- writing this: a role without EXECUTE created a table, and RLS was on).
--
-- Local databases and CI do not have the function, so this does nothing
-- there.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end
$$;
