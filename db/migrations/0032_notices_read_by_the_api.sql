-- 0032: the API marks a person's notices read (ADR 0018, 4.7).
-- People reach the database through the API, which connects as ase_app.
-- 0025 let only a signed-in person mark read_at, so the API couldn't. The
-- 0025 triggers still apply: read once, at the time it happens, and only
-- read_at and emailed_at ever change. The API marks only the asking
-- person's own notices.
grant update (read_at) on public.notifications to ase_app;
