-- 0017: the receipt chain (ADR 0011, 2.8).
--
-- Every intent's outcome is sealed in one receipt; anything that happens to
-- it afterwards in a signed addendum. Each workspace's entries form a chain:
-- each hash covers the one before it. The receipts table of 0006 held no
-- rows anywhere (checked on ase-dev, 2026-12-09), so it is reshaped here.

-- 1. The entry stores the exact bytes that were hashed (`canonical`).
-- `body` is generated from them, for queries only; the hash never uses it.
alter table public.receipts drop constraint receipts_intent_id_key;
alter table public.receipts drop column body;
alter table public.receipts
  add column kind text not null check (kind in ('receipt', 'addendum')),
  -- Addenda only: the seq of the intent's receipt, earlier in the chain.
  add column receipt_seq bigint,
  add column canonical text not null check (char_length(canonical) between 2 and 262144),
  add column body jsonb generated always as (canonical::jsonb) stored,
  -- Ed25519 over the hash's 64 characters, base64 (64 bytes).
  add column signature text not null check (signature ~ '^[A-Za-z0-9+/]{86}==$'),
  -- The first 16 hex characters of the SHA-256 of the public key.
  add column key_id text not null check (key_id ~ '^[0-9a-f]{16}$'),
  add constraint receipts_addendum_names_receipt check (
    (kind = 'addendum') = (receipt_seq is not null) and (receipt_seq is null or receipt_seq < seq)
  );

-- One receipt per intent; any number of addenda.
create unique index receipts_one_per_intent_idx on public.receipts (intent_id)
  where kind = 'receipt';
create index receipts_intent_idx on public.receipts (workspace_id, intent_id, seq);

-- 2. The database refuses a broken link (ADR 0011, 2.4, the second wall).
-- Appends in one workspace are serialised by an advisory lock, which the
-- sealer takes first (app.lock_receipt_chain) and this trigger takes again.
-- The trigger runs as the inserting role, so RLS keeps it in its workspace.
create function app.lock_receipt_chain(p_workspace uuid) returns void
language sql set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('ase.receipts:' || p_workspace::text, 0))
$$;
grant execute on function app.lock_receipt_chain(uuid) to ase_app;

create function app.receipts_link() returns trigger
language plpgsql set search_path = ''
as $$
declare
  head_seq bigint;
  head_hash text;
begin
  perform app.lock_receipt_chain(new.workspace_id);
  select r.seq, r.hash into head_seq, head_hash
  from public.receipts r
  where r.workspace_id = new.workspace_id
  order by r.seq desc
  limit 1;
  if new.seq <> coalesce(head_seq, 0) + 1 then
    raise exception 'receipt seq % does not follow %', new.seq, coalesce(head_seq, 0)
      using errcode = 'P0001';
  end if;
  if new.prev_hash is distinct from head_hash then
    raise exception 'receipt prev_hash is not the previous entry''s hash' using errcode = 'P0001';
  end if;
  -- The same text the domain hashes (receiptHashInput), as UTF-8.
  if new.hash <> encode(sha256(convert_to(
       'ase-receipt-v1' || chr(10) || new.workspace_id::text || chr(10) || new.seq::text
       || chr(10) || coalesce(new.prev_hash, '') || chr(10) || new.canonical, 'UTF8')), 'hex') then
    raise exception 'receipt hash does not match its entry' using errcode = 'P0001';
  end if;
  if new.kind = 'addendum' and not exists (
    select 1 from public.receipts r
    where r.workspace_id = new.workspace_id and r.seq = new.receipt_seq
      and r.kind = 'receipt' and r.intent_id = new.intent_id
  ) then
    raise exception 'an addendum must name its intent''s receipt' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger receipts_link before insert on public.receipts
  for each row execute function app.receipts_link();

-- 3. Nothing can forget to seal (ADR 0011, 2.5): every change a receipt
-- records queues a seal_receipt job in the same transaction. The job is
-- safe to run any number of times; it seals only what changed.
create function app.enqueue_seal() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'spend_intents' then
    if tg_op = 'UPDATE' and old.status is not distinct from new.status then
      return null;
    end if;
    if new.status not in ('blocked', 'rejected', 'expired', 'failed', 'voided', 'settled',
                          'needs_attention') then
      return null;
    end if;
    insert into public.outbox (workspace_id, kind, payload)
    values (new.workspace_id, 'seal_receipt', jsonb_build_object('intent_id', new.id));
  else
    insert into public.outbox (workspace_id, kind, payload)
    values (new.workspace_id, 'seal_receipt', jsonb_build_object('intent_id', new.intent_id));
  end if;
  return null;
end
$$;
-- Cards and attempts: on insert, or when the status really changes.
create function app.enqueue_seal_for_row() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status then
    return null;
  end if;
  insert into public.outbox (workspace_id, kind, payload)
  values (new.workspace_id, 'seal_receipt', jsonb_build_object('intent_id', new.intent_id));
  return null;
end
$$;

create trigger spend_intents_enqueue_seal
  after insert or update of status on public.spend_intents
  for each row execute function app.enqueue_seal();
create trigger settlement_events_enqueue_seal
  after insert on public.settlement_events
  for each row execute function app.enqueue_seal();
-- A card or attempt that appears, closes or resolves after the receipt
-- changes its facts too (a sweep can find a card the issuer made late).
create trigger cards_enqueue_seal
  after insert or update of status on public.cards
  for each row execute function app.enqueue_seal_for_row();
create trigger rail_attempts_enqueue_seal
  after insert or update of status on public.rail_attempts
  for each row execute function app.enqueue_seal_for_row();

-- The verifier ignores intents with a seal still to come.
create index outbox_pending_seal_idx on public.outbox ((payload ->> 'intent_id'))
  where kind = 'seal_receipt' and status = 'pending';

-- 4. The verify command checks every workspace; under RLS the worker can
-- list them only through this.
create function app.receipt_workspaces() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select distinct workspace_id from public.spend_intents order by 1
$$;
revoke all on function app.receipt_workspaces() from public;
grant execute on function app.receipt_workspaces() to ase_app;
