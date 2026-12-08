-- 0014: pin the search_path of app.cards_closed_is_final (from 0013).
--
-- Every other function sets search_path = ''. Without it, a role that can
-- create objects earlier in the path could make this trigger resolve a name
-- to its own object (Supabase linter 0011). The body only compares the row's
-- own columns, so nothing in it needs a schema.
alter function app.cards_closed_is_final() set search_path = '';
