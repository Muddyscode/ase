-- 0016: indexes for Unit 9's hot lookups (Unit 9 optimizer, measured).
--
-- On 500k attempts, 750k settlement rows and 300k cards, each of these
-- queries scanned its table; with the index each takes about 0.1 ms:
--   app.rail_workspace for a transfer or bill: ~32 ms -> ~0.12 ms
--     (every webhook intake and every match tick runs it)
--   settlement rows for an intent:             ~28 ms -> ~0.09 ms
--   cards for an intent:                       ~16 ms -> ~0.11 ms
-- The partial unique indexes of 0013 and 0015 do not cover these: a query
-- for every kind, or every card, cannot use an index limited to some.
create index rail_attempts_idempotency_key_idx on public.rail_attempts (idempotency_key);
create index settlement_events_intent_idx on public.settlement_events (intent_id);
create index cards_intent_idx on public.cards (intent_id);
