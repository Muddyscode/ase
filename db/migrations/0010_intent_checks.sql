-- 0010: the intent-check cache (ADR 0007, section 2.5).
--
-- "Same question, same answer" for 24 hours: when an agent asks for the same
-- thing for the same reason under the same mandate version, Claude is not
-- asked again. Only real verdicts are stored; a timeout, an error, a refusal
-- or an unreadable answer is never cached, so it is asked again next time.

create table public.intent_checks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id),
  -- SHA-256 of mandate id and version, rail, merchant or payee id, and the
  -- normalised task and reason. The amount is left out on purpose: Claude
  -- judges purpose; amounts are the hard rules' job.
  question_hash text not null check (question_hash ~ '^[0-9a-f]{64}$'),
  verdict text not null check (verdict in ('consistent', 'unclear', 'inconsistent')),
  -- Claude's short reason. Untrusted text: shown as plain text only.
  reason text not null check (char_length(reason) <= 200),
  model text not null check (char_length(model) between 1 and 100),
  created_at timestamptz not null default now()
);
create index intent_checks_lookup_idx
  on public.intent_checks (workspace_id, question_hash, created_at desc);

create trigger intent_checks_append_only before update or delete on public.intent_checks
  for each row execute function app.forbid_change();

alter table public.intent_checks enable row level security;

create policy intent_checks_app on public.intent_checks to ase_app
  using (workspace_id = app.current_workspace())
  with check (workspace_id = app.current_workspace());
create policy intent_checks_member_read on public.intent_checks for select to authenticated
  using (app.is_member(workspace_id));

-- Start from nothing (Supabase grants broadly on new tables), then add back.
revoke all on public.intent_checks from anon, authenticated, ase_app;
grant select, insert on public.intent_checks to ase_app;
grant select on public.intent_checks to authenticated;
