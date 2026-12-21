-- 0046: the 18:00 summary covers sandbox workspaces too (Michael, 21
-- December).
--
-- 0025 wrote the daily summary for live workspaces only. Sandbox owners are
-- testing with their agents and want the same evening picture. A sandbox's
-- summary says so first, so nobody takes test payments for real money.
-- Everything else is as 0025 had it: one summary per person, workspace and
-- day, only for people who want it, counting what agents asked for.

create or replace function app.daily_summaries(p_day date) returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  day_start timestamptz := (p_day::timestamp) at time zone 'Africa/Lagos';
  written integer;
begin
  with counts as (
    select i.workspace_id, w.kind,
      count(*) as asked,
      count(*) filter (where i.status = 'settled') as paid,
      count(*) filter (where i.status = 'awaiting_approval') as waiting,
      count(*) filter (where i.status in ('blocked', 'rejected', 'expired', 'failed',
                                         'needs_attention'))
        as stopped
    from public.spend_intents i
    join public.workspaces w on w.id = i.workspace_id
    where i.prepared_by is null
      and i.created_at >= day_start and i.created_at < day_start + interval '1 day'
    group by i.workspace_id, w.kind
  ), inserted as (
    insert into public.notifications (workspace_id, user_id, kind, title, body, summary_day)
    select c.workspace_id, m.user_id, 'daily_summary',
      case c.kind when 'sandbox' then 'Your sandbox agents today' else 'Your agents today' end,
      case c.kind when 'sandbox' then 'In your sandbox, no real money moved. ' else '' end
      || format('Your agents asked for %s payment%s today: %s paid, %s waiting for approval, %s stopped.',
        c.asked, case when c.asked = 1 then '' else 's' end, c.paid, c.waiting, c.stopped),
      p_day
    from counts c
    join public.members m on m.workspace_id = c.workspace_id
    where app.wants_notice(c.workspace_id, m.user_id, 'daily_summary')
    on conflict (workspace_id, user_id, summary_day) where kind = 'daily_summary' do nothing
    returning 1
  )
  select count(*) into written from inserted;
  return written;
end
$$;
revoke all on function app.daily_summaries(date) from public;
