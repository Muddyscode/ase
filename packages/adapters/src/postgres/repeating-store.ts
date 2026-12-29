/**
 * Repeating payments over Postgres (migrations 0042 and 0043). The triggers
 * there check every rule again: who may set up or answer, which moves are
 * allowed, that terms are never edited and that nothing is deleted. The
 * runner claims due payments across workspaces through 0043's
 * security-definer function, then works inside each workspace as ase_app.
 */
import type {
  ClaimedRepeating,
  DateAmount,
  MemberRole,
  OpenRun,
  OpenRunState,
  RepeatingPayee,
  RepeatingRecord,
  RepeatingStore,
  RepeatingTransaction,
  RunnerStore,
  RunnerTransaction,
  StoredTerms,
  TermsState,
} from "@ase/application";
import { AgentId, WorkspaceId, isPassableLimit, type PassableLimit } from "@ase/domain";
import type {
  AmountKind,
  GivenAnswer,
  LocalDay,
  PauseReason,
  RepeatEnds,
  RepeatEvery,
  RepeatingRail,
  RepeatingStatus,
} from "@ase/domain";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const day = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

interface PaymentRow {
  id: string;
  label: string;
  status: RepeatingStatus;
  pause_reason: PauseReason | null;
  paid_count: number;
  failures_in_row: number;
  created_by: string;
  created_at: string;
  ended_at: string | null;
}

interface TermsRow {
  id: string;
  repeating_id: string;
  version: number;
  rail: RepeatingRail;
  payee_id: string;
  amount_kind: AmountKind;
  amount_minor: string;
  ceiling_minor: string | null;
  every: RepeatEvery;
  starts_on: LocalDay;
  ends: RepeatEnds;
  ends_on: LocalDay | null;
  end_count: number | null;
  state: TermsState;
  proposed_by: string;
  created_at: string;
  decided_at: string | null;
  payee_confirmed_name: string | null;
  payee_confirmed_by: string | null;
  signed_ms: string | null;
}

interface PayeeRow {
  id: string;
  label: string;
  kind: RepeatingPayee["kind"];
  status: RepeatingPayee["status"];
  verified_name: string | null;
  replaces: boolean;
}

const PAYEE_COLUMNS = `p.id::text, p.label, p.kind, p.status, p.verified_name,
  p.replaces_payee_id is not null as replaces`;

const toPayee = (r: PayeeRow): RepeatingPayee => ({
  id: r.id,
  label: r.label,
  kind: r.kind,
  status: r.status,
  verifiedName: r.verified_name,
  replacesAnother: r.replaces,
});

const PAYMENT_COLUMNS = `r.id::text, r.label, r.status, r.pause_reason, r.paid_count,
  r.failures_in_row, r.created_by::text, ${ms("r.created_at")} as created_at,
  case when r.ended_at is null then null else ${ms("r.ended_at")} end as ended_at`;

const TERMS_COLUMNS = `t.id::text, t.repeating_id::text, t.version, t.rail, t.payee_id::text,
  t.amount_kind, t.amount_minor::text, t.ceiling_minor::text, t.every,
  ${day("t.starts_on")} as starts_on, t.ends, ${day("t.ends_on")} as ends_on, t.end_count,
  t.state, t.proposed_by::text, ${ms("t.created_at")} as created_at,
  case when t.decided_at is null then null else ${ms("t.decided_at")} end as decided_at,
  t.payee_confirmed_name, t.payee_confirmed_by::text,
  case when t.payee_signed_in_at is null then null else ${ms("t.payee_signed_in_at")} end
    as signed_ms`;

const toTerms = (r: TermsRow, answers: readonly GivenAnswer[]): StoredTerms => ({
  id: r.id,
  version: r.version,
  rail: r.rail,
  payeeId: r.payee_id,
  amountKind: r.amount_kind,
  amountMinor: BigInt(r.amount_minor),
  ceilingMinor: r.ceiling_minor === null ? null : BigInt(r.ceiling_minor),
  every: r.every,
  startsOn: r.starts_on,
  ends: r.ends,
  endsOn: r.ends_on,
  endCount: r.end_count,
  state: r.state,
  proposedBy: r.proposed_by,
  createdAt: toInstant(r.created_at),
  decidedAt: r.decided_at === null ? null : toInstant(r.decided_at),
  answers,
  payeeConfirmed:
    r.payee_confirmed_name === null || r.payee_confirmed_by === null || r.signed_ms === null
      ? null
      : {
          name: r.payee_confirmed_name,
          by: r.payee_confirmed_by,
          signedInAt: toInstant(r.signed_ms),
        },
});

/** Each payment with its terms, their answers and the payee, in three more queries. */
async function records(sql: Sql, rows: readonly PaymentRow[]): Promise<RepeatingRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const terms = await sql.query<TermsRow>(
    `select ${TERMS_COLUMNS} from public.repeating_payment_terms t
     where t.repeating_id = any($1::uuid[]) order by t.version`,
    [ids],
  );
  const answers = await sql.query<{ terms_id: string } & GivenAnswer>(
    `select a.terms_id::text as terms_id, a.user_id::text as "userId", a.step, a.answer
     from public.repeating_payment_answers a
     where a.terms_id = any($1::uuid[]) order by a.step`,
    [terms.map((t) => t.id)],
  );
  const payees = await sql.query<PayeeRow>(
    `select ${PAYEE_COLUMNS} from public.payees p
     where p.id = any($1::uuid[])`,
    [[...new Set(terms.map((t) => t.payee_id))]],
  );
  const payeeById = new Map(payees.map((p) => [p.id, p]));
  const answersOf = (termsId: string) =>
    answers
      .filter((a) => a.terms_id === termsId)
      .map(({ userId, step, answer }) => ({ userId, step: Number(step) as 1 | 2, answer }));

  return rows.map((r) => {
    const mine = terms.filter((t) => t.repeating_id === r.id);
    const pick = (state: TermsState) => {
      const t = mine.find((x) => x.state === state);
      return t === undefined ? null : toTerms(t, answersOf(t.id));
    };
    const current = pick("approved");
    const pending = pick("awaiting_approval");
    // The payee being set up or paid; for a waiting change, the new one.
    const payeeId = pending?.payeeId ?? current?.payeeId ?? mine.at(-1)?.payee_id;
    const payee = payeeId === undefined ? undefined : payeeById.get(payeeId);
    return {
      id: r.id,
      label: r.label,
      status: r.status,
      pauseReason: r.pause_reason,
      paidCount: r.paid_count,
      failuresInRow: r.failures_in_row,
      createdBy: r.created_by,
      createdAt: toInstant(r.created_at),
      endedAt: r.ended_at === null ? null : toInstant(r.ended_at),
      current,
      pending,
      lastVersion: mine.reduce((most, t) => Math.max(most, t.version), 0),
      payee: payee === undefined ? null : toPayee(payee),
    };
  });
}

function transaction(sql: Sql, workspaceId: string): RepeatingTransaction {
  return {
    async deskThreshold() {
      const rows = await sql.query<{ threshold: string }>(
        `select m.approval_threshold_minor::text as threshold
         from public.mandates m join public.agents a on a.id = m.agent_id
         where a.workspace_id = $1 and a.is_desk and m.currency = 'NGN'
           and m.active_from <= now() and m.revoked_at is null
         order by m.version desc limit 1`,
        [workspaceId],
      );
      return rows[0] === undefined ? null : BigInt(rows[0].threshold);
    },

    async singleApproverMax() {
      const rows = await sql.query<{ max: string }>(
        `select single_approver_max_minor::text as max from public.approval_ladders
         where workspace_id = $1 order by version desc limit 1`,
        [workspaceId],
      );
      if (rows[0] === undefined) throw new Error("workspace has no approval ladder");
      return BigInt(rows[0].max);
    },

    async answerer(userId) {
      if (!UUID.test(userId)) return null;
      const rows = await sql.query<{ role: MemberRole; limit_minor: string | null }>(
        `select role, approval_limit_minor::text as limit_minor from public.members
         where workspace_id = $1 and user_id = $2::uuid`,
        [workspaceId, userId],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : {
            userId,
            role: r.role,
            limitMinor: r.limit_minor === null ? null : BigInt(r.limit_minor),
          };
    },

    async payee(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<PayeeRow>(
        `select ${PAYEE_COLUMNS} from public.payees p
         where p.workspace_id = $1 and p.id = $2`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : toPayee(rows[0]);
    },

    async list() {
      const rows = await sql.query<PaymentRow>(
        `select ${PAYMENT_COLUMNS} from public.repeating_payments r
         where r.workspace_id = $1 order by r.created_at desc, r.id desc limit 200`,
        [workspaceId],
      );
      return records(sql, rows);
    },

    async find(id, lock = false) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<PaymentRow>(
        `select ${PAYMENT_COLUMNS} from public.repeating_payments r
         where r.workspace_id = $1 and r.id = $2 ${lock ? "for update" : ""}`,
        [workspaceId, id],
      );
      return (await records(sql, rows))[0] ?? null;
    },

    async create({ label, createdBy, terms, approved, payeeConfirmed }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.repeating_payments (workspace_id, label, status, created_by)
         values ($1, $2, $3, $4) returning id::text`,
        [workspaceId, label, approved ? "active" : "awaiting_approval", createdBy],
      );
      const id = rows[0]!.id;
      await this.addTerms({
        repeatingId: id,
        version: 1,
        terms,
        proposedBy: createdBy,
        approved,
        payeeConfirmed,
      });
      return id;
    },

    async addTerms({ repeatingId, version, terms: t, proposedBy, approved, payeeConfirmed }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.repeating_payment_terms
           (workspace_id, repeating_id, version, rail, payee_id, amount_kind, amount_minor,
            ceiling_minor, every, starts_on, ends, ends_on, end_count, state, proposed_by,
            payee_confirmed_name, payee_confirmed_by, payee_signed_in_at)
         values ($1, $2, $3, $4, $5, $6, $7::bigint, $8::bigint, $9, $10::date, $11,
                 $12::date, $13, $14, $15, $16, $17::uuid, ${at("$18")})
         returning id::text`,
        [
          workspaceId,
          repeatingId,
          version,
          t.rail,
          t.payeeId,
          t.amountKind,
          String(t.amountMinor),
          t.ceilingMinor === null ? null : String(t.ceilingMinor),
          t.every,
          t.startsOn,
          t.ends,
          t.endsOn,
          t.endCount,
          approved ? "approved" : "awaiting_approval",
          proposedBy,
          payeeConfirmed?.name ?? null,
          payeeConfirmed?.by ?? null,
          payeeConfirmed === null ? null : String(payeeConfirmed.signedInAt),
        ],
      );
      return rows[0]!.id;
    },

    async setTermsState(termsId, state) {
      await sql.query(
        `update public.repeating_payment_terms set state = $3
         where workspace_id = $1 and id = $2`,
        [workspaceId, termsId, state],
      );
    },

    async addAnswer({ termsId, userId, step, answer }) {
      await sql.query(
        `insert into public.repeating_payment_answers (workspace_id, terms_id, user_id, step, answer)
         values ($1, $2, $3, $4, $5)`,
        [workspaceId, termsId, userId, step, answer],
      );
    },

    async setStatus(id, status, pauseReason, resetFailures = false) {
      await sql.query(
        `update public.repeating_payments
            set status = $3, pause_reason = $4,
                failures_in_row = case when $5 then 0 else failures_in_row end
         where workspace_id = $1 and id = $2`,
        [workspaceId, id, status, pauseReason, resetFailures],
      );
    },

    async setDateAmount({ repeatingId, dueOn, amountMinor, setBy }) {
      await sql.query(
        `insert into public.repeating_payment_date_amounts
           (workspace_id, repeating_id, due_on, amount_minor, set_by)
         values ($1, $2, $3::date, $4::bigint, $5)`,
        [workspaceId, repeatingId, dueOn, String(amountMinor), setBy],
      );
    },

    async dateAmounts(repeatingId, from) {
      const rows = await sql.query<{
        due_on: LocalDay;
        amount_minor: string;
        set_by: string;
        created_at: string;
      }>(
        `select distinct on (d.due_on) ${day("d.due_on")} as due_on, d.amount_minor::text,
                d.set_by::text, ${ms("d.created_at")} as created_at
         from public.repeating_payment_date_amounts d
         where d.workspace_id = $1 and d.repeating_id = $2 and d.due_on >= $3::date
         order by d.due_on, d.created_at desc, d.id desc`,
        [workspaceId, repeatingId, from],
      );
      return rows.map((r): DateAmount => ({
        dueOn: r.due_on,
        amountMinor: BigInt(r.amount_minor),
        setBy: r.set_by,
        setAt: toInstant(r.created_at),
      }));
    },

    async limitCheck(repeatingId) {
      const rows = await sql.query<{
        id: string;
        due_on: LocalDay;
        state: "upcoming" | "held";
        limits_stopping: string[];
        pass_limits: string[] | null;
        pass_by: string | null;
        pass_holds: boolean;
        held_ms: string | null;
      }>(
        `select r.id::text, ${day("r.due_on")} as due_on, r.state, r.limits_stopping,
                r.pass_limits, r.pass_by::text,
                coalesce(app.repeating_date_amount(r.id) <= r.pass_amount_minor, false)
                  as pass_holds,
                case when r.held_since is null then null else ${ms("r.held_since")} end as held_ms
         from public.repeating_payment_runs r
         where r.workspace_id = $1 and r.repeating_id = $2
           and r.state in ('upcoming', 'held') and cardinality(r.limits_stopping) > 0
         order by r.due_on limit 1`,
        [workspaceId, repeatingId],
      );
      const r = rows[0];
      if (r === undefined) return null;
      return {
        runId: r.id,
        dueOn: r.due_on,
        state: r.state,
        limits: r.limits_stopping.filter(isPassableLimit),
        passed: r.pass_holds ? (r.pass_limits ?? []).filter(isPassableLimit) : [],
        passedBy: r.pass_holds ? r.pass_by : null,
        heldSince: r.held_ms === null ? null : toInstant(r.held_ms),
      };
    },

    async passDate(userId, runId) {
      try {
        const rows = await sql.query<{ passed: string[] }>(
          "select app.pass_repeating_date($1, $2) as passed",
          [userId, runId],
        );
        return { kind: "passed", limits: (rows[0]?.passed ?? []).filter(isPassableLimit) };
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (code === "42501") return { kind: "not_owner" };
        if (code === "P0001" || code === "P0002") return { kind: "not_open" };
        throw e;
      }
    },
  };
}

export function postgresRepeatingStore(db: Database): RepeatingStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

interface OpenRunRow {
  id: string;
  due_on: LocalDay;
  state: OpenRunState;
  amount_minor: string | null;
  attempts: number;
  first_ms: string | null;
  next_ms: string | null;
  terms_id: string;
  rail: RepeatingRail;
  payee_id: string;
  amount_kind: AmountKind;
  terms_amount_minor: string;
  ceiling_minor: string | null;
  proposed_by: string;
  payee_confirmed_by: string | null;
  intent_id: string | null;
  intent_status: string | null;
  failure_code: string | null;
  intent_checks: { rule?: unknown; outcome?: unknown; code?: unknown }[] | null;
  reminded_ms: string | null;
  held_ms: string | null;
  held_notice_ms: string | null;
  limits_stopping: string[] | null;
  pass_limits: string[] | null;
  pass_by: string | null;
  pass_amount_minor: string | null;
}

const passable = (v: readonly string[] | null): PassableLimit[] =>
  (v ?? []).filter(isPassableLimit);

const maybe = (v: string | null) => (v === null ? null : toInstant(v));

function runnerTransaction(sql: Sql, workspaceId: string): RunnerTransaction {
  const base = transaction(sql, workspaceId);
  return {
    find: (id, lock) => base.find(id, lock),
    answerer: (userId) => base.answerer(userId),
    setStatus: (id, status, reason, reset) => base.setStatus(id, status, reason, reset),

    async desk() {
      const rows = await sql.query<{ id: string }>(
        `select id::text from public.agents where workspace_id = $1 and is_desk limit 1`,
        [workspaceId],
      );
      return rows[0] === undefined ? null : AgentId(rows[0].id);
    },

    async openRun(repeatingId) {
      const rows = await sql.query<OpenRunRow>(
        `select r.id::text, ${day("r.due_on")} as due_on, r.state, r.amount_minor::text,
                r.attempts,
                case when r.first_attempt_at is null then null else ${ms("r.first_attempt_at")} end
                  as first_ms,
                case when r.next_attempt_at is null then null else ${ms("r.next_attempt_at")} end
                  as next_ms,
                t.id::text as terms_id, t.rail, t.payee_id::text, t.amount_kind,
                t.amount_minor::text as terms_amount_minor, t.ceiling_minor::text,
                t.proposed_by::text, t.payee_confirmed_by::text,
                i.id::text as intent_id, i.status as intent_status, f.code as failure_code,
                d.checks as intent_checks,
                case when r.reminded_at is null then null else ${ms("r.reminded_at")} end
                  as reminded_ms,
                case when r.held_since is null then null else ${ms("r.held_since")} end as held_ms,
                case when r.held_notice_at is null then null else ${ms("r.held_notice_at")} end
                  as held_notice_ms,
                r.limits_stopping, r.pass_limits, r.pass_by::text, r.pass_amount_minor::text
         from public.repeating_payment_runs r
         join public.repeating_payment_terms t
           on t.workspace_id = r.workspace_id and t.id = r.terms_id
         left join lateral (
           select a.intent_id from public.repeating_payment_attempts a
           where a.workspace_id = r.workspace_id and a.run_id = r.id
           order by a.attempt_no desc limit 1
         ) last on true
         left join public.spend_intents i
           on i.workspace_id = r.workspace_id and i.id = last.intent_id
         left join public.intent_failures f
           on f.workspace_id = r.workspace_id and f.intent_id = i.id
         left join lateral (
           select x.checks from public.decisions x
           where x.intent_id = i.id order by x.decided_at desc, x.id desc limit 1
         ) d on true
         where r.workspace_id = $1 and r.repeating_id = $2
           and r.state in ('upcoming', 'held', 'paying', 'retry_wait')
         order by r.due_on limit 1`,
        [workspaceId, repeatingId],
      );
      const r = rows[0];
      if (r === undefined) return null;
      const run: OpenRun = {
        id: r.id,
        dueOn: r.due_on,
        state: r.state,
        amountMinor: r.amount_minor === null ? null : BigInt(r.amount_minor),
        attempts: r.attempts,
        firstAttemptAt: r.first_ms === null ? null : toInstant(r.first_ms),
        nextAttemptAt: r.next_ms === null ? null : toInstant(r.next_ms),
        terms: {
          id: r.terms_id,
          rail: r.rail,
          payeeId: r.payee_id,
          amountKind: r.amount_kind,
          amountMinor: BigInt(r.terms_amount_minor),
          ceilingMinor: r.ceiling_minor === null ? null : BigInt(r.ceiling_minor),
          proposedBy: r.proposed_by,
          payeeConfirmedBy: r.payee_confirmed_by,
        },
        lastIntent:
          r.intent_id === null || r.intent_status === null
            ? null
            : {
                id: r.intent_id,
                status: r.intent_status,
                failureCode: r.failure_code,
                checks: (r.intent_checks ?? []).map((c) => ({
                  rule: String(c.rule),
                  outcome: String(c.outcome),
                  code: typeof c.code === "string" ? c.code : null,
                })),
              },
        remindedAt: maybe(r.reminded_ms),
        heldSince: maybe(r.held_ms),
        heldNoticeAt: maybe(r.held_notice_ms),
        limitsStopping: passable(r.limits_stopping),
        pass:
          r.pass_limits === null || r.pass_by === null || r.pass_amount_minor === null
            ? null
            : {
                rules: passable(r.pass_limits),
                by: r.pass_by,
                upToMinor: BigInt(r.pass_amount_minor),
              },
      };
      return run;
    },

    async lastDue(repeatingId) {
      const rows = await sql.query<{ due_on: LocalDay }>(
        `select ${day("max(r.due_on)")} as due_on from public.repeating_payment_runs r
         where r.workspace_id = $1 and r.repeating_id = $2`,
        [workspaceId, repeatingId],
      );
      return rows[0]?.due_on ?? null;
    },

    async dateAmount(repeatingId, dueOn) {
      const rows = await sql.query<{ amount_minor: string }>(
        `select d.amount_minor::text from public.repeating_payment_date_amounts d
         where d.workspace_id = $1 and d.repeating_id = $2 and d.due_on = $3::date
         order by d.created_at desc, d.id desc limit 1`,
        [workspaceId, repeatingId, dueOn],
      );
      return rows[0] === undefined ? null : BigInt(rows[0].amount_minor);
    },

    async intentByKey(desk, key) {
      const rows = await sql.query<{ id: string }>(
        `select id::text from public.spend_intents
         where workspace_id = $1 and agent_id = $2 and idempotency_key = $3`,
        [workspaceId, desk, key],
      );
      return rows[0]?.id ?? null;
    },

    async addRun({ repeatingId, termsId, dueOn, amountMinor }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.repeating_payment_runs
           (workspace_id, repeating_id, terms_id, due_on, amount_minor, state)
         values ($1, $2, $3, $4::date, $5::bigint, 'upcoming') returning id::text`,
        [workspaceId, repeatingId, termsId, dueOn, String(amountMinor)],
      );
      return rows[0]!.id;
    },

    async updateRun(runId, u) {
      const has = (v: unknown) => v !== undefined;
      await sql.query(
        `update public.repeating_payment_runs set
           state = $3,
           amount_minor = case when $4 then $5::bigint else amount_minor end,
           attempts = case when $6 then $7::smallint else attempts end,
           first_attempt_at = case when $8 then ${at("$9")} else first_attempt_at end,
           next_attempt_at = case when $10 then
${at("$11")} else next_attempt_at end,
           failure_code = case when $12 then $13 else failure_code end,
           reminded_at = case when $14 then ${at("$15")} else reminded_at end,
           held_since = case when $16 then ${at("$17")} else held_since end,
           held_notice_at = case when $18 then ${at("$19")} else held_notice_at end,
           limits_stopping = case when $20 then $21::text[] else limits_stopping end
         where workspace_id = $1 and id = $2`,
        [
          workspaceId,
          runId,
          u.state,
          has(u.amountMinor),
          u.amountMinor === undefined ? null : String(u.amountMinor),
          has(u.attempts),
          u.attempts ?? null,
          has(u.firstAttemptAt),
          u.firstAttemptAt === undefined ? null : String(u.firstAttemptAt),
          has(u.nextAttemptAt),
          u.nextAttemptAt === undefined || u.nextAttemptAt === null
            ? null
            : String(u.nextAttemptAt),
          has(u.failureCode),
          u.failureCode ?? null,
          has(u.remindedAt),
          u.remindedAt === undefined ? null : String(u.remindedAt),
          has(u.heldSince),
          u.heldSince === undefined ? null : String(u.heldSince),
          has(u.heldNoticeAt),
          u.heldNoticeAt === undefined ? null : String(u.heldNoticeAt),
          has(u.limitsStopping),
          u.limitsStopping === undefined || u.limitsStopping === null
            ? null
            : [...u.limitsStopping],
        ],
      );
    },

    async addAttempt(runId, attemptNo) {
      await sql.query(
        `insert into public.repeating_payment_attempts (workspace_id, run_id, attempt_no)
         values ($1, $2, $3)`,
        [workspaceId, runId, attemptNo],
      );
    },

    async linkAttempt(runId, attemptNo, intentId) {
      await sql.query(
        `update public.repeating_payment_attempts set intent_id = $4
         where workspace_id = $1 and run_id = $2 and attempt_no = $3 and intent_id is null`,
        [workspaceId, runId, attemptNo, intentId],
      );
    },

    async setCounters(repeatingId, paidCount, failuresInRow) {
      await sql.query(
        `update public.repeating_payments set paid_count = $3, failures_in_row = $4
         where workspace_id = $1 and id = $2`,
        [workspaceId, repeatingId, paidCount, failuresInRow],
      );
    },

    async notify(repeatingId, title, body) {
      await sql.query(`select app.notify_repeating($1, $2, $3)`, [repeatingId, title, body]);
    },

    async release(repeatingId, next, seen) {
      await sql.query(`select app.release_repeating($1, ${at("$2")}, ${at("$3")})`, [
        repeatingId,
        next === null ? null : String(next),
        seen === null ? null : String(seen),
      ]);
    },
  };
}

/**
 * The runner's store. `claim` runs outside any workspace through 0043's
 * function; everything else runs in one workspace as ase_app under RLS.
 */
export function postgresRepeatingRunnerStore(db: Database): RunnerStore {
  return {
    async claim(limit, leaseMs, now) {
      const rows = await db.query<{
        id: string;
        workspace_id: string;
        seen_ms: string | null;
      }>(
        `select c.id::text, c.workspace_id::text,
                case when c.seen_next_run_at is null then null
                     else ${ms("c.seen_next_run_at")} end as seen_ms
         from app.claim_repeating($1, $2, ${at("$3")}) c`,
        [limit, leaseMs, String(now)],
      );
      return rows.map((r): ClaimedRepeating => ({
        id: r.id,
        workspaceId: WorkspaceId(r.workspace_id),
        seenNextRunAt: r.seen_ms === null ? null : toInstant(r.seen_ms),
      }));
    },
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(runnerTransaction(sql, workspaceId));
      });
    },
  };
}
