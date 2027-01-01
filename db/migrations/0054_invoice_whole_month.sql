-- 0054: an invoice counts the whole Lagos month.
--
-- 0026 added a month to the moment the month starts. The database adds it in
-- UTC, where 1 December in Lagos is still 30 November, so the month ended on 30
-- December and payments settled on the 31st were on no invoice. March lost
-- three days. The end is now the start of the next month in Lagos.
--
-- Invoices already made are not changed.
do $$
declare
  def text := pg_get_functiondef('app.make_invoices(date)'::regprocedure);
  old_end constant text := 'i.settled_at < month_start + interval ''1 month''';
begin
  if position(old_end in def) = 0 then
    raise exception 'app.make_invoices is not as 0054 expects';
  end if;
  execute replace(def, old_end,
    'i.settled_at < (p_period + interval ''1 month'') at time zone ''Africa/Lagos''');
end
$$;
