-- 0012: FX quotes, ready to be locked (ADR 0008, section 2.8).
--
-- A quote says what an intent's dollars cost in naira, until it expires 60 s
-- after it is written. It is locked once, on approval (the 0005 guard). This
-- migration adds where the rate came from and when it was true, and makes
-- the database refuse what the code must never do: lock two quotes for one
-- intent, quote a naira payment, or store a naira cost that does not match
-- the rate.

alter table public.fx_quotes
  add column source text not null
    check (char_length(source) between 1 and 64 and source ~ '^[!-~]+$'),
  add column rate_as_of timestamptz not null;

alter table public.fx_quotes
  -- Rounded up to the next kobo (A4). numeric is exact, so this is the same
  -- sum the domain does with bigint.
  add constraint fx_quotes_sell_matches_rate
    check (sell_minor = ceil(buy_minor::numeric * rate_micro / 100000000)),
  add constraint fx_quotes_ttl
    check (expires_at = created_at + interval '60 seconds'),
  add constraint fx_quotes_rate_not_from_the_future
    check (rate_as_of <= created_at);

-- Two racing approvals cannot both lock a quote for the same intent.
create unique index fx_quotes_one_locked_idx on public.fx_quotes (intent_id)
  where locked_at is not null;

-- Quotes belong to card intents only, and buy exactly the intent's amount.
create function app.fx_quotes_for_card_intent() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  i record;
begin
  select rail, amount_minor into i
  from public.spend_intents
  where workspace_id = new.workspace_id and id = new.intent_id;
  if not found then
    raise exception 'an FX quote needs its intent' using errcode = 'P0001';
  end if;
  if i.rail <> 'card' then
    raise exception 'only card intents are quoted; this one is a %', i.rail using errcode = 'P0001';
  end if;
  if new.buy_minor <> i.amount_minor then
    raise exception 'an FX quote buys exactly the intent''s amount' using errcode = 'P0001';
  end if;
  return new;
end
$$;
create trigger fx_quotes_for_card_intent before insert on public.fx_quotes
  for each row execute function app.fx_quotes_for_card_intent();
