/**
 * Repeating payments over Postgres (migration 0042). The triggers there
 * check every rule again: who may set up or answer, which moves are allowed,
 * that terms are never edited and that nothing is deleted.
 */
import type {
  DateAmount,
  MemberRole,
  RepeatingPayee,
  RepeatingRecord,
  RepeatingStore,
  RepeatingTransaction,
  StoredTerms,
  TermsState,
} from "@ase/application";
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
import { ms, toInstant } from "./intent-store";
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
}

interface PayeeRow {
  id: string;
  label: string;
  kind: RepeatingPayee["kind"];
  status: RepeatingPayee["status"];
}

const PAYMENT_COLUMNS = `r.id::text, r.label, r.status, r.pause_reason, r.paid_count,
  r.failures_in_row, r.created_by::text, ${ms("r.created_at")} as created_at,
  case when r.ended_at is null then null else ${ms("r.ended_at")} end as ended_at`;

const TERMS_COLUMNS = `t.id::text, t.repeating_id::text, t.version, t.rail, t.payee_id::text,
  t.amount_kind, t.amount_minor::text, t.ceiling_minor::text, t.every,
  ${day("t.starts_on")} as starts_on, t.ends, ${day("t.ends_on")} as ends_on, t.end_count,
  t.state, t.proposed_by::text, ${ms("t.created_at")} as created_at,
  case when t.decided_at is null then null else ${ms("t.decided_at")} end as decided_at`;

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
    `select p.id::text, p.label, p.kind, p.status from public.payees p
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
      payee: payee === undefined ? null : { ...payee },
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
        `select p.id::text, p.label, p.kind, p.status from public.payees p
         where p.workspace_id = $1 and p.id = $2`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : { ...rows[0] };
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

    async create({ label, createdBy, terms, approved }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.repeating_payments (workspace_id, label, status, created_by)
         values ($1, $2, $3, $4) returning id::text`,
        [workspaceId, label, approved ? "active" : "awaiting_approval", createdBy],
      );
      const id = rows[0]!.id;
      await this.addTerms({ repeatingId: id, version: 1, terms, proposedBy: createdBy, approved });
      return id;
    },

    async addTerms({ repeatingId, version, terms: t, proposedBy, approved }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.repeating_payment_terms
           (workspace_id, repeating_id, version, rail, payee_id, amount_kind, amount_minor,
            ceiling_minor, every, starts_on, ends, ends_on, end_count, state, proposed_by)
         values ($1, $2, $3, $4, $5, $6, $7::bigint, $8::bigint, $9, $10::date, $11,
                 $12::date, $13, $14, $15)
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
