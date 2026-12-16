-- 0025: notices in the app and by email (ADR 0016 rules 30 and 31; ADR
-- 0017, 0025). Each person chooses which kinds they get, per workspace.

-- 1. Choices. No row means the defaults from rule 30.
create table public.notification_preferences (
  workspace_id uuid not null references public.workspaces (id),
  user_id uuid not null references auth.users (id),
  approvals_waiting boolean not null default true,
  daily_summary boolean not null default true,
  payment_problems boolean not null default true,
  product_news boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create function app.notification_preferences_touch() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.members m
                 where m.workspace_id = new.workspace_id and m.user_id = new.user_id) then
    raise exception 'only a member of the workspace has notice choices there'
      using errcode = 'P0001';
  end if;
  if tg_op = 'UPDATE' and (new.workspace_id <> old.workspace_id or new.user_id <> old.user_id) then
    raise exception 'notice choices belong to one person and workspace' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end
$$;
revoke all on function app.notification_preferences_touch() from public;
create trigger notification_preferences_touch before insert or update
  on public.notification_preferences
  for each row execute function app.notification_preferences_touch();
create trigger notification_preferences_no_delete before delete on public.notification_preferences
  for each row execute function app.forbid_change();

alter table public.notification_preferences enable row level security;
revoke all on public.notification_preferences from anon, authenticated, ase_app;
create policy notification_preferences_app on public.notification_preferences to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
-- A person reads and sets their own choices, and nobody else's.
create policy notification_preferences_own on public.notification_preferences to authenticated
  using (user_id = auth.uid() and app.is_member(workspace_id))
  with check (user_id = auth.uid() and app.is_member(workspace_id));
grant select, insert, update on public.notification_preferences to ase_app, authenticated;

-- Does this person want this kind of notice here?
create function app.wants_notice(p_workspace_id uuid, p_user_id uuid, p_kind text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case p_kind
    when 'approval_waiting' then coalesce(p.approvals_waiting, true)
    when 'daily_summary' then coalesce(p.daily_summary, true)
    when 'payment_problem' then coalesce(p.payment_problems, true)
    when 'product_news' then coalesce(p.product_news, false)
    else false
  end
  from (select 1) one
  left join public.notification_preferences p
    on p.workspace_id = p_workspace_id and p.user_id = p_user_id
$$;
revoke all on function app.wants_notice(uuid, uuid, text) from public;
grant execute on function app.wants_notice(uuid, uuid, text) to ase_app;

-- 2. Notices. The text never holds a web address (rule 31): the app builds
--    a plain link to its own page from the kind and the payment.
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  user_id uuid not null references auth.users (id),
  kind text not null
    check (kind in ('approval_waiting', 'daily_summary', 'payment_problem', 'product_news')),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  intent_id uuid,
  -- The Lagos day a summary covers; one summary per person, workspace and day.
  summary_day date,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  emailed_at timestamptz,
  foreign key (workspace_id, intent_id) references public.spend_intents (workspace_id, id),
  check ((kind = 'daily_summary') = (summary_day is not null)),
  check (intent_id is null or kind in ('approval_waiting', 'payment_problem')),
  check (kind not in ('approval_waiting', 'payment_problem') or intent_id is not null),
  check (title !~* '(https?:|www\.|://)' and body !~* '(https?:|www\.|://)')
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unemailed_idx on public.notifications (created_at)
  where emailed_at is null;
create unique index notifications_one_summary on public.notifications
  (workspace_id, user_id, summary_day) where kind = 'daily_summary';

-- Only to members, only kinds they want (otherwise nothing is written), and
-- always new: unread and not yet emailed.
create function app.notifications_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.members m
                 where m.workspace_id = new.workspace_id and m.user_id = new.user_id) then
    raise exception 'notices go only to members of the workspace' using errcode = 'P0001';
  end if;
  if not app.wants_notice(new.workspace_id, new.user_id, new.kind) then
    return null;
  end if;
  new.created_at := now();
  new.read_at := null;
  new.emailed_at := null;
  return new;
end
$$;
revoke all on function app.notifications_before_insert() from public;
create trigger notifications_before_insert before insert on public.notifications
  for each row execute function app.notifications_before_insert();

create trigger notifications_columns before update or delete on public.notifications
  for each row execute function app.allow_only_columns('read_at', 'emailed_at');

-- Read and emailed are each marked once, at the time it happens.
create function app.notifications_marks() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.read_at is distinct from old.read_at then
    if old.read_at is not null or new.read_at is null then
      raise exception 'a notice is marked read once' using errcode = 'P0001';
    end if;
    new.read_at := now();
  end if;
  if new.emailed_at is distinct from old.emailed_at then
    if old.emailed_at is not null or new.emailed_at is null then
      raise exception 'a notice is marked emailed once' using errcode = 'P0001';
    end if;
    new.emailed_at := now();
  end if;
  return new;
end
$$;
revoke all on function app.notifications_marks() from public;
create trigger notifications_marks before update on public.notifications
  for each row execute function app.notifications_marks();

alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated, ase_app;
create policy notifications_app on public.notifications to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy notifications_own on public.notifications to authenticated
  using (user_id = auth.uid() and app.is_member(workspace_id))
  with check (user_id = auth.uid() and app.is_member(workspace_id));
grant select, insert on public.notifications to ase_app;
grant update (emailed_at) on public.notifications to ase_app;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- 3. The 18:00 Lagos summary of what agents asked for that day. Run by a
--    Supabase Cron job (db/ops/daily-summary.sql), not by the API. Safe to
--    run twice: one summary per person, workspace and day. Live workspaces
--    only. People's own payments on the desk are not counted.
create function app.daily_summaries(p_day date) returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  day_start timestamptz := (p_day::timestamp) at time zone 'Africa/Lagos';
  written integer;
begin
  with counts as (
    select i.workspace_id,
      count(*) as asked,
      count(*) filter (where i.status = 'settled') as paid,
      count(*) filter (where i.status = 'awaiting_approval') as waiting,
      count(*) filter (where i.status in ('blocked', 'rejected', 'expired', 'failed',
                                         'needs_attention'))
        as stopped
    from public.spend_intents i
    join public.workspaces w on w.id = i.workspace_id and w.kind = 'live'
    where i.prepared_by is null
      and i.created_at >= day_start and i.created_at < day_start + interval '1 day'
    group by i.workspace_id
  ), inserted as (
    insert into public.notifications (workspace_id, user_id, kind, title, body, summary_day)
    select c.workspace_id, m.user_id, 'daily_summary',
      'Your agents today',
      format('Your agents asked for %s payment%s today: %s paid, %s waiting for approval, %s stopped.',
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
