-- 0050: the limits an owner types at setup become the agent's rules
-- (Michael, 29 December; ADR 0020).
--
-- 0028 let only the payments desk's mandates name every saved payee. A rule
-- set written at setup needs the same: the workspace has no payees yet, and
-- a rule that listed none would let the agent pay nobody. What keeps this
-- safe is unchanged: only an owner or payer can save a payee, never an
-- agent; a new payee cools off; and the first payment to it, or to one whose
-- bank details changed, needs a person (0022).
drop trigger mandates_every_saved on public.mandates;
drop function app.mandates_every_saved();
