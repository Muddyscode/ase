-- 0044: what the public Request API access form asks (screen 52, unit 51).
--
-- The spec asks a developer for their company, what they are building,
-- which agent or framework, how many payments a month they expect, and a
-- callback address. 0027 kept the first two. This adds the other three to
-- key_requests, for the console to read when deciding. They are null for
-- requests asked inside a workspace, which already know these things.
--
-- The callback address is only kept, to read: Àṣẹ never calls it. Webhook
-- addresses are added in the app after a key exists, and are checked there.

alter table public.key_requests
  add column framework text
    check (framework is null or char_length(btrim(framework)) between 1 and 120),
  add column monthly_payments text
    check (monthly_payments is null
      or monthly_payments in ('under_100', '100_to_1000', '1000_to_10000', 'over_10000')),
  add column callback_url text
    check (callback_url is null
      or (callback_url ~ '^https://[^\s/?#@]+(/[^\s]*)?$' and char_length(callback_url) <= 2000));

-- Only the public page fills them.
alter table public.key_requests
  add constraint key_requests_public_details
    check (source = 'public_page'
      or (framework is null and monthly_payments is null and callback_url is null));

-- Asking from the public page, with the three new answers. The old
-- function stays for requests asked inside a workspace.
create function app.request_key_public(p_email text, p_name text, p_company text,
  p_use_case text, p_framework text, p_monthly_payments text, p_callback_url text,
  p_scopes text[])
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  insert into public.key_requests (source, workspace_id, requested_by, email, name, company,
    use_case, environment, scopes, framework, monthly_payments, callback_url)
  values ('public_page', null, null, lower(btrim(p_email)), btrim(p_name),
    nullif(btrim(p_company), ''), btrim(p_use_case), 'sandbox', p_scopes,
    btrim(p_framework), p_monthly_payments, nullif(btrim(p_callback_url), ''))
  returning id into new_id;
  return new_id;
end
$$;
revoke all on function app.request_key_public(text, text, text, text, text, text, text, text[])
  from public;
grant execute on function app.request_key_public(text, text, text, text, text, text, text, text[])
  to ase_app;

-- The console reads them. The return type changes, so the function is
-- dropped and made again with the same arguments and grants.
drop function app.console_key_requests(uuid, uuid, text, bigint, uuid, integer);
create function app.console_key_requests(p_operator uuid, p_id uuid, p_status text,
  p_before_ms bigint,
  p_before_id uuid, p_limit integer)
returns table (id uuid, source text, workspace_id uuid, email text, name text, company text,
  use_case text, environment text, scopes text[], status text, created_ms text,
  decided_ms text, decision_note text, key_id uuid, framework text, monthly_payments text,
  callback_url text)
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
      r.decision_note, r.key_id, r.framework, r.monthly_payments, r.callback_url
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
