-- 0035: what the console API reads (ADR 0018, 4.10; ADR 0016 rules 40, 44
-- to 48).
--
-- The console's writes already exist and record an admin_actions row each:
-- sessions (0029), audience (0020), key requests (0027) and prices (0026).
-- The API connects as ase_app, which row security keeps to one workspace,
-- so the console reads go through these functions. Each one checks the
-- caller is an operator first, and none of them changes anything. Lists
-- page newest first by (time, id), at millisecond precision.

-- Workspaces, payments today, waiting key requests, Claude spend today.
create function app.console_overview(p_operator uuid, p_day_start timestamptz)
returns table (workspaces bigint, payments_today bigint, waiting_key_requests bigint,
  claude_micro_usd_today bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query select
    (select count(*) from public.workspaces),
    (select count(*) from public.spend_intents i where i.created_at >= p_day_start),
    (select count(*) from public.key_requests r where r.status = 'pending'),
    (select coalesce(sum(c.cost_micro_usd), 0)::bigint from public.claude_calls c
       where c.created_at >= p_day_start);
end
$$;
revoke all on function app.console_overview(uuid, timestamptz) from public;
grant execute on function app.console_overview(uuid, timestamptz) to ase_app;

-- Every workspace, read only. p_id names one; otherwise a page.
create function app.console_workspaces(p_operator uuid, p_id uuid, p_before_ms bigint,
  p_before_id uuid, p_limit integer)
returns table (id uuid, name text, audience text, kind text, members bigint,
  created_ms text, paused boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select w.id, w.name, w.audience, w.kind,
      (select count(*) from public.members m where m.workspace_id = w.id),
      floor(extract(epoch from w.created_at) * 1000)::bigint::text,
      (select s.paused from app.pause_state(w.id) s)
    from public.workspaces w
    where (p_id is null or w.id = p_id)
      and (p_before_ms is null
        or (date_trunc('milliseconds', w.created_at), w.id)
           < (timestamptz 'epoch' + p_before_ms * interval '1 millisecond', p_before_id))
    order by date_trunc('milliseconds', w.created_at) desc, w.id desc
    limit least(greatest(p_limit, 1), 51);
end
$$;
revoke all on function app.console_workspaces(uuid, uuid, bigint, uuid, integer) from public;
grant execute on function app.console_workspaces(uuid, uuid, bigint, uuid, integer) to ase_app;

-- Every key request, with where it came from (rule 40). p_id names one;
-- p_status filters.
create function app.console_key_requests(p_operator uuid, p_id uuid, p_status text,
  p_before_ms bigint,
  p_before_id uuid, p_limit integer)
returns table (id uuid, source text, workspace_id uuid, email text, name text, company text,
  use_case text, environment text, scopes text[], status text, created_ms text,
  decided_ms text, decision_note text, key_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select r.id, r.source, r.workspace_id, r.email, r.name, r.company, r.use_case,
      r.environment, r.scopes, r.status,
      floor(extract(epoch from r.created_at) * 1000)::bigint::text,
      case when r.decided_at is null then null
        else floor(extract(epoch from r.decided_at) * 1000)::bigint::text end,
      r.decision_note, r.key_id
    from public.key_requests r
    where (p_id is null or r.id = p_id)
      and (p_status is null or r.status = p_status)
      and (p_before_ms is null
        or (date_trunc('milliseconds', r.created_at), r.id)
           < (timestamptz 'epoch' + p_before_ms * interval '1 millisecond', p_before_id))
    order by date_trunc('milliseconds', r.created_at) desc, r.id desc
    limit least(greatest(p_limit, 1), 51);
end
$$;
revoke all on function app.console_key_requests(uuid, uuid, text, bigint, uuid, integer) from public;
grant execute on function app.console_key_requests(uuid, uuid, text, bigint, uuid, integer) to ase_app;

-- The API request log (ADR 0018, section 5). p_workspace filters.
create function app.console_api_requests(p_operator uuid, p_workspace uuid, p_before_ms bigint,
  p_before_id bigint, p_limit integer)
returns table (id bigint, at_ms text, workspace_id uuid, caller text, method text, path text,
  status smallint, error_code text, duration_ms integer)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select q.id, floor(extract(epoch from q.at) * 1000)::bigint::text, q.workspace_id,
      q.caller, q.method, q.path, q.status, q.error_code, q.duration_ms
    from public.api_requests q
    where (p_workspace is null or q.workspace_id = p_workspace)
      and (p_before_ms is null
        or (date_trunc('milliseconds', q.at), q.id)
           < (timestamptz 'epoch' + p_before_ms * interval '1 millisecond', p_before_id))
    order by date_trunc('milliseconds', q.at) desc, q.id desc
    limit least(greatest(p_limit, 1), 51);
end
$$;
revoke all on function app.console_api_requests(uuid, uuid, bigint, bigint, integer) from public;
grant execute on function app.console_api_requests(uuid, uuid, bigint, bigint, integer) to ase_app;

-- The operator's own action log (rule 47): only their own rows.
create function app.console_actions(p_operator uuid, p_before_ms bigint, p_before_id uuid,
  p_limit integer)
returns table (id uuid, at_ms text, action text, target_id uuid, details jsonb)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_operator(p_operator);
  return query
    select a.id, floor(extract(epoch from a.created_at) * 1000)::bigint::text, a.action,
      a.target_id, a.details
    from public.admin_actions a
    where a.operator_id = p_operator
      and (p_before_ms is null
        or (date_trunc('milliseconds', a.created_at), a.id)
           < (timestamptz 'epoch' + p_before_ms * interval '1 millisecond', p_before_id))
    order by date_trunc('milliseconds', a.created_at) desc, a.id desc
    limit least(greatest(p_limit, 1), 51);
end
$$;
revoke all on function app.console_actions(uuid, bigint, uuid, integer) from public;
grant execute on function app.console_actions(uuid, bigint, uuid, integer) to ase_app;

create index admin_actions_operator_idx on public.admin_actions (operator_id, created_at desc);
create index key_requests_created_idx on public.key_requests (created_at desc, id desc);
