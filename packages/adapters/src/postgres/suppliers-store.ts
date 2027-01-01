/**
 * Branches, suppliers and bills over Postgres (migrations 0051 and 0053), as
 * ase_app inside the member's workspace. The full account number is never read here.
 */
import type {
  BillPayment,
  BillRecord,
  BillStatus,
  BranchRecord,
  ClaimedWorkspace,
  RegularRecord,
  SupplierRecord,
  SupplierRunnerStore,
  SupplierRunnerTransaction,
  SuppliersStore,
  SuppliersTransaction,
} from "@ase/application";
import {
  AgentId,
  WorkspaceId,
  invoiceKey,
  isBillWait,
  isIntentStatus,
  isPassableLimit,
  mondayOf,
  type LocalDay,
  type RegularEvery,
} from "@ase/domain";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maybeMs = (column: string) => `case when ${column} is null then null else ${ms(column)} end`;
const maybeInstant = (text: string | null) => (text === null ? null : toInstant(text));

interface BranchRow {
  id: string;
  name: string;
  created_ms: string;
  closed_ms: string | null;
}
const BRANCH = `b.id::text, b.name, ${ms("b.created_at")} as created_ms,
  ${maybeMs("b.closed_at")} as closed_ms`;
const branch = (r: BranchRow): BranchRecord => ({
  id: r.id,
  name: r.name,
  createdAt: toInstant(r.created_ms),
  closedAt: maybeInstant(r.closed_ms),
});

interface SupplierRow {
  id: string;
  payee_id: string;
  payee_removed: boolean;
  payee_replaces: boolean;
  label: string;
  bank_code: string;
  account_last4: string;
  verified_name: string;
  added_by: string;
  created_ms: string;
  stopped_ms: string | null;
  version: number | null;
  terms_payee_id: string;
  weekly_allowance_minor: string;
  set_by: string;
  terms_ms: string;
  payee_confirmed: boolean;
}
const SUPPLIER = `select s.id::text, s.payee_id::text, p.status = 'disabled' as payee_removed,
    p.replaces_payee_id is not null as payee_replaces, p.label, p.bank_code, p.account_last4,
    p.verified_name, s.added_by::text, ${ms("s.created_at")} as created_ms,
    ${maybeMs("s.stopped_at")} as stopped_ms, t.version, t.payee_id::text as terms_payee_id,
    t.weekly_allowance_minor::text, t.set_by::text, ${ms("t.created_at")} as terms_ms,
    t.payee_confirmed_name is not null as payee_confirmed
  from public.suppliers s
  join public.payees p on p.id = s.payee_id and p.workspace_id = s.workspace_id
  left join lateral (
    select * from public.supplier_terms x where x.supplier_id = s.id
    order by x.version desc limit 1
  ) t on true
  where s.workspace_id = $1`;
const supplier = (r: SupplierRow): SupplierRecord => ({
  id: r.id,
  payeeId: r.payee_id,
  payeeRemoved: r.payee_removed,
  payeeReplacesAnother: r.payee_replaces,
  name: r.label,
  bankCode: r.bank_code,
  accountLast4: r.account_last4,
  verifiedName: r.verified_name,
  addedBy: r.added_by,
  createdAt: toInstant(r.created_ms),
  stoppedAt: maybeInstant(r.stopped_ms),
  terms:
    r.version === null
      ? null
      : {
          version: r.version,
          payeeId: r.terms_payee_id,
          weeklyAllowanceMinor: BigInt(r.weekly_allowance_minor),
          setBy: r.set_by,
          createdAt: toInstant(r.terms_ms),
          payeeConfirmedBy: r.payee_confirmed ? r.set_by : null,
        },
});

interface BillRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  branch_id: string | null;
  branch_name: string | null;
  amount_minor: string;
  due_on: LocalDay;
  invoice_number: string | null;
  status: BillStatus;
  repeat_of: string | null;
  replaces_bill_id: string | null;
  recorded_by: string;
  created_ms: string;
  cancelled_by: string | null;
  cancelled_ms: string | null;
  closed_ms: string | null;
  regular_id: string | null;
  waiting_for: string | null;
  waiting_ms: string | null;
  limits_stopping: string[] | null;
  told: number;
  look_ms: string | null;
  tries_from: number;
  /** Every payment made for it, oldest first. Times and amounts as text. */
  payments: readonly PaymentJson[];
}
interface PaymentJson {
  no: number;
  intent: string;
  status: string;
  failure: string | null;
  made: string;
  ended: string | null;
  live: boolean;
  auto: boolean;
  allowed: boolean;
  allowance: string;
  used: string;
  approved_by: readonly string[];
}
const BILL = `select i.id::text, i.supplier_id::text, p.label as supplier_name, i.branch_id::text,
    b.name as branch_name, i.amount_minor::text, to_char(i.due_on, 'YYYY-MM-DD') as due_on,
    i.invoice_number, i.status, i.repeat_of::text, i.replaces_bill_id::text, i.recorded_by::text,
    ${ms("i.created_at")} as created_ms, i.cancelled_by::text,
    ${maybeMs("i.cancelled_at")} as cancelled_ms, ${maybeMs("i.closed_at")} as closed_ms,
    i.regular_id::text, i.waiting_for, ${maybeMs("i.waiting_since")} as waiting_ms,
    i.limits_stopping, i.told, ${maybeMs("i.look_at")} as look_ms, i.tries_from,
    coalesce(pay.list, '[]'::jsonb) as payments
  from public.supplier_bills i
  join public.suppliers s on s.id = i.supplier_id
  join public.payees p on p.id = s.payee_id
  left join public.branches b on b.id = i.branch_id
  left join lateral (
    select jsonb_agg(jsonb_build_object(
        'no', a.attempt_no, 'intent', a.intent_id, 'status', n.status, 'failure', f.code,
        'made', ${ms("a.created_at")}, 'ended', ${maybeMs("a.ended_at")},
        'live', a.live, 'auto', a.auto,
        'allowed', coalesce(n.standing_approval_minor >= n.amount_minor, false), 'allowance', a.weekly_allowance_minor::text,
        'used', a.week_used_minor::text,
        'approved_by', coalesce((select jsonb_agg(v.user_id order by v.step)
          from public.approvals v where v.intent_id = a.intent_id and v.answer = 'approve'),
          '[]'::jsonb)
      ) order by a.attempt_no) as list
    from public.supplier_bill_attempts a
    join public.spend_intents n on n.id = a.intent_id
    left join public.intent_failures f on f.intent_id = a.intent_id
    where a.bill_id = i.id
  ) pay on true
  where i.workspace_id = $1`;
const payment = (p: PaymentJson): BillPayment => {
  if (!isIntentStatus(p.status)) throw new Error(`payment ${p.intent} has an unknown status`);
  return {
    intentId: p.intent,
    status: p.status,
    madeAt: toInstant(p.made),
    live: p.live,
    auto: p.auto,
    weeklyAllowanceMinor: BigInt(p.allowance),
    weekUsedMinor: BigInt(p.used),
    approvedBy: p.approved_by,
  };
};
const bill = (r: BillRow): BillRecord => ({
  id: r.id,
  supplierId: r.supplier_id,
  supplierName: r.supplier_name,
  branchId: r.branch_id,
  branchName: r.branch_name,
  amountMinor: BigInt(r.amount_minor),
  dueOn: r.due_on,
  invoiceNumber: r.invoice_number,
  status: r.status,
  repeatOf: r.repeat_of,
  replacesBillId: r.replaces_bill_id,
  recordedBy: r.recorded_by,
  createdAt: toInstant(r.created_ms),
  cancelledBy: r.cancelled_by,
  cancelledAt: maybeInstant(r.cancelled_ms),
  closedAt: maybeInstant(r.closed_ms),
  regularId: r.regular_id,
  waitingFor: r.waiting_for !== null && isBillWait(r.waiting_for) ? r.waiting_for : null,
  waitingSince: maybeInstant(r.waiting_ms),
  limitsStopping: (r.limits_stopping ?? []).filter(isPassableLimit),
  told: r.told,
  lookAt: maybeInstant(r.look_ms),
  payment: r.payments.length === 0 ? null : payment(r.payments.at(-1)!),
  attempts: r.payments.length,
  tries: r.payments
    .filter((p) => !p.live && p.no > r.tries_from)
    .map((p) => ({
      status: p.status,
      failureCode: p.failure,
      allowed: p.allowed,
      madeAt: toInstant(p.made),
      endedAt: toInstant(p.ended ?? p.made),
    })),
});

interface RegularRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  branch_id: string | null;
  branch_name: string | null;
  amount_minor: string | null;
  every: RegularEvery;
  first_due: LocalDay;
  done_through: LocalDay | null;
  figure_due: LocalDay | null;
  reminded_on: LocalDay | null;
  set_by: string;
  created_ms: string;
  stopped_ms: string | null;
}
const localDay = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`;
const REGULAR = `select g.id::text, g.supplier_id::text, p.label as supplier_name,
    g.branch_id::text, b.name as branch_name, g.amount_minor::text, g.every,
    ${localDay("g.first_due")} as first_due, ${localDay("g.done_through")} as done_through,
    ${localDay("g.figure_due")} as figure_due, ${localDay("g.reminded_on")} as reminded_on,
    g.set_by::text, ${ms("g.created_at")} as created_ms, ${maybeMs("g.stopped_at")} as stopped_ms
  from public.supplier_regulars g
  join public.suppliers s on s.id = g.supplier_id
  join public.payees p on p.id = s.payee_id
  left join public.branches b on b.id = g.branch_id
  where g.workspace_id = $1`;
const regular = (r: RegularRow): RegularRecord => ({
  id: r.id,
  supplierId: r.supplier_id,
  supplierName: r.supplier_name,
  branchId: r.branch_id,
  branchName: r.branch_name,
  amountMinor: r.amount_minor === null ? null : BigInt(r.amount_minor),
  every: r.every,
  firstDue: r.first_due,
  doneThrough: r.done_through,
  figureDue: r.figure_due,
  remindedOn: r.reminded_on,
  setBy: r.set_by,
  createdAt: toInstant(r.created_ms),
  stoppedAt: maybeInstant(r.stopped_ms),
});

function transaction(sql: Sql, workspaceId: string): SuppliersTransaction {
  const oneBill = async (where: string, params: readonly unknown[]) => {
    const rows = await sql.query<BillRow>(`${BILL} and ${where}`, [workspaceId, ...params]);
    return rows[0] === undefined ? null : bill(rows[0]);
  };
  return {
    async branches() {
      const rows = await sql.query<BranchRow>(
        `select ${BRANCH} from public.branches b where b.workspace_id = $1
         order by (b.closed_at is not null), lower(b.name), b.id`,
        [workspaceId],
      );
      return rows.map(branch);
    },

    async branch(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<BranchRow>(
        `select ${BRANCH} from public.branches b where b.workspace_id = $1 and b.id = $2`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : branch(rows[0]);
    },

    async addBranch(name, by) {
      const rows = await sql.query<BranchRow>(
        `insert into public.branches as b (workspace_id, name, created_by) values ($1, $2, $3)
         on conflict (workspace_id, lower(name)) where closed_at is null do nothing
         returning ${BRANCH}`,
        [workspaceId, name, by],
      );
      return rows[0] === undefined ? null : branch(rows[0]);
    },

    async closeBranch(id) {
      await sql.query(
        `update public.branches set closed_at = now()
         where workspace_id = $1 and id = $2 and closed_at is null`,
        [workspaceId, id],
      );
    },

    async suppliers() {
      const rows = await sql.query<SupplierRow>(`${SUPPLIER} order by lower(p.label), s.id`, [
        workspaceId,
      ]);
      return rows.map(supplier);
    },

    async supplier(id, lock = false) {
      if (!UUID.test(id)) return null;
      // Lock first, then read: the read sees what the last holder wrote.
      if (lock) {
        await sql.query(
          "select 1 from public.suppliers where workspace_id = $1 and id = $2 for update",
          [workspaceId, id],
        );
      }
      const rows = await sql.query<SupplierRow>(`${SUPPLIER} and s.id = $2`, [workspaceId, id]);
      return rows[0] === undefined ? null : supplier(rows[0]);
    },

    async livePayee(id) {
      if (!UUID.test(id)) return false;
      const rows = await sql.query(
        `select 1 from public.payees p where p.workspace_id = $1 and p.id = $2
           and p.kind = 'bank_account' and p.status <> 'disabled'
         for share`,
        [workspaceId, id],
      );
      return rows.length > 0;
    },

    async addSupplier(payeeId, by) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.suppliers (workspace_id, payee_id, added_by) values ($1, $2, $3)
         on conflict (payee_id) do nothing returning id::text`,
        [workspaceId, payeeId, by],
      );
      return rows[0]?.id ?? null;
    },

    async addTerms(t) {
      await sql.query(
        `insert into public.supplier_terms
           (workspace_id, supplier_id, version, payee_id, weekly_allowance_minor, set_by,
            payee_confirmed_name, payee_signed_in_at)
         values ($1, $2, $3, $4, $5::bigint, $6, $7, ${at("$8")})`,
        [
          workspaceId,
          t.supplierId,
          t.version,
          t.payeeId,
          String(t.weeklyAllowanceMinor),
          t.setBy,
          t.confirmed?.name ?? null,
          t.confirmed === null ? null : String(t.confirmed.signedInAt),
        ],
      );
    },

    async stopSupplier(id, by) {
      await sql.query(
        `update public.suppliers set stopped_by = $3, stopped_at = now()
         where workspace_id = $1 and id = $2`,
        [workspaceId, id, by],
      );
    },

    async openBills(supplierId) {
      const rows = await sql.query<BillRow>(
        `${BILL} and i.status = 'open' and ($2::uuid is null or i.supplier_id = $2::uuid)
         order by i.due_on, i.seq`,
        [workspaceId, supplierId ?? null],
      );
      return rows.map(bill);
    },

    async closedBills(status, limit) {
      // Each order has its own index (0051, 0053).
      const rows = await sql.query<BillRow>(
        status === "cancelled"
          ? `${BILL} and i.status = 'cancelled' order by i.cancelled_at desc, i.seq desc limit $2`
          : `${BILL} and i.status = '${status}' order by i.closed_at desc, i.seq desc limit $2`,
        [workspaceId, limit],
      );
      return rows.map(bill);
    },

    async payingRules(today) {
      const agents = await sql.query<{
        id: string;
        paused: boolean;
        threshold: string | null;
        single: string;
      }>(
        `select a.id::text, a.status = 'paused' as paused,
                (select m.approval_threshold_minor::text from public.mandates m
                 where m.agent_id = a.id and m.currency = 'NGN' and m.revoked_at is null
                   and m.active_from <= now()
                 order by m.version desc limit 1) as threshold,
                (select l.single_approver_max_minor::text from public.approval_ladders l
                 where l.workspace_id = a.workspace_id order by l.version desc limit 1) as single
         from public.agents a where a.workspace_id = $1 and a.is_supplier_agent`,
        [workspaceId],
      );
      const agent = agents[0];
      const monday = mondayOf(today);
      const weeks = await sql.query<{ supplier_id: string; week: LocalDay; paid: string }>(
        `select supplier_id::text, ${localDay("week")} as week, sum(amount_minor)::text as paid
         from public.supplier_bill_attempts
         where workspace_id = $1 and live and auto and week >= $2::date
         group by supplier_id, week`,
        [workspaceId, monday],
      );
      const paidByWeek = new Map<string, Map<LocalDay, bigint>>();
      for (const w of weeks) {
        const own = paidByWeek.get(w.supplier_id) ?? new Map<LocalDay, bigint>();
        own.set(w.week, BigInt(w.paid));
        paidByWeek.set(w.supplier_id, own);
      }
      // A person's yes keeps the bill in its due date's week, or the week it
      // was paid in when that came later.
      const approved = await sql.query<{
        id: string;
        supplier_id: string;
        amount_minor: string;
        due_on: LocalDay;
        paid_on: LocalDay;
      }>(
        `select b.id::text, b.supplier_id::text, b.amount_minor::text,
                ${localDay("b.due_on")} as due_on,
                ${localDay("(a.created_at at time zone 'Africa/Lagos')")} as paid_on
         from public.supplier_bill_attempts a
         join public.supplier_bills b on b.id = a.bill_id and b.workspace_id = a.workspace_id
         where a.workspace_id = $1 and a.live and not a.auto and b.status = 'paid'
           and (a.week >= $2::date or b.due_on >= $2::date)
         order by b.due_on, b.seq`,
        [workspaceId, monday],
      );
      return {
        agent: agent === undefined ? null : { id: AgentId(agent.id), paused: agent.paused },
        thresholdMinor: agent?.threshold == null ? null : BigInt(agent.threshold),
        singleApproverMaxMinor: BigInt(agent?.single ?? "0"),
        paidByWeek,
        approved: approved.map((r) => ({
          id: r.id,
          supplierId: r.supplier_id,
          amountMinor: BigInt(r.amount_minor),
          dueOn: r.due_on,
          paidOn: r.paid_on,
        })),
      };
    },

    async tryAgain(billId) {
      await sql.query(
        `update public.supplier_bills b
            set waiting_for = null, waiting_since = null, limits_stopping = null, told = 0,
                look_at = null,
                tries_from = (select count(*) from public.supplier_bill_attempts a
                              where a.bill_id = b.id)
          where b.workspace_id = $1 and b.id = $2`,
        [workspaceId, billId],
      );
      await sql.query("select app.look_at_suppliers()");
    },

    async people() {
      const rows = await sql.query<{ id: string; name: string | null }>(
        "select user_id::text as id, coalesce(name, email) as name from app.workspace_people()",
      );
      return new Map(rows.flatMap((r) => (r.name === null ? [] : [[r.id, r.name] as const])));
    },

    async bill(id, lock = false) {
      if (!UUID.test(id)) return null;
      if (lock) {
        await sql.query(
          "select 1 from public.supplier_bills where workspace_id = $1 and id = $2 for update",
          [workspaceId, id],
        );
      }
      return oneBill("i.id = $2", [id]);
    },

    async lockKey(by, key) {
      await sql.query("select pg_advisory_xact_lock(hashtextextended($1, 51))", [
        `${workspaceId}:${by}:${key}`,
      ]);
    },

    billByKey: (by, key) => oneBill("i.recorded_by = $2 and i.idempotency_key = $3", [by, key]),

    async billByInvoice(supplierId, invoiceNumber) {
      const rows = await sql.query<{ id: string }>(
        `select i.id::text from public.supplier_bills i
         where i.workspace_id = $1 and i.supplier_id = $2 and i.invoice_key = $3
           and i.status not in ('cancelled', 'declined')`,
        [workspaceId, supplierId, invoiceKey(invoiceNumber)],
      );
      return rows[0]?.id ?? null;
    },

    async addBill({ facts, replacesBillId, recordedBy, key, regularId }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.supplier_bills
           (workspace_id, supplier_id, branch_id, amount_minor, due_on, invoice_number,
            replaces_bill_id, recorded_by, idempotency_key, regular_id)
         values ($1, $2, $3, $4::bigint, $5::date, $6, $7, $8, $9, $10) returning id::text`,
        [
          workspaceId,
          facts.supplierId,
          facts.branchId,
          String(facts.amountMinor),
          facts.dueOn,
          facts.invoiceNumber,
          replacesBillId,
          recordedBy,
          key,
          regularId,
        ],
      );
      return rows[0]!.id;
    },

    async cancelBill(id, by) {
      await sql.query(
        `update public.supplier_bills
            set status = 'cancelled', cancelled_by = $3, cancelled_at = now()
         where workspace_id = $1 and id = $2`,
        [workspaceId, id, by],
      );
    },

    async regulars() {
      const rows = await sql.query<RegularRow>(
        `${REGULAR} and g.stopped_at is null order by lower(p.label), g.created_at, g.id`,
        [workspaceId],
      );
      return rows.map(regular);
    },

    async regular(id, lock = false) {
      if (!UUID.test(id)) return null;
      if (lock) {
        await sql.query(
          "select 1 from public.supplier_regulars where workspace_id = $1 and id = $2 for update",
          [workspaceId, id],
        );
      }
      const rows = await sql.query<RegularRow>(`${REGULAR} and g.id = $2`, [workspaceId, id]);
      return rows[0] === undefined ? null : regular(rows[0]);
    },

    async regularByKey(by, key) {
      const rows = await sql.query<RegularRow>(
        `${REGULAR} and g.set_by = $2 and g.idempotency_key = $3`,
        [workspaceId, by, key],
      );
      return rows[0] === undefined ? null : regular(rows[0]);
    },

    async addRegular(r) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.supplier_regulars
           (workspace_id, supplier_id, branch_id, amount_minor, every, first_due, set_by,
            idempotency_key)
         values ($1, $2, $3, $4::bigint, $5, $6::date, $7, $8) returning id::text`,
        [
          workspaceId,
          r.supplierId,
          r.branchId,
          r.amountMinor === null ? null : String(r.amountMinor),
          r.every,
          r.firstDue,
          r.setBy,
          r.key,
        ],
      );
      return rows[0]!.id;
    },

    async stopRegular(id, by) {
      await sql.query(
        `update public.supplier_regulars set stopped_by = $3, stopped_at = now()
         where workspace_id = $1 and id = $2`,
        [workspaceId, id, by],
      );
    },

    async noteRegular(id, note) {
      await sql.query(
        `update public.supplier_regulars
            set done_through = coalesce($3::date, done_through),
                figure_due = coalesce($4::date, figure_due),
                reminded_on = coalesce($5::date, reminded_on)
         where workspace_id = $1 and id = $2`,
        [
          workspaceId,
          id,
          note.doneThrough ?? null,
          note.figureDue ?? null,
          note.remindedOn ?? null,
        ],
      );
    },
  };
}

function runnerTransaction(sql: Sql, workspaceId: string): SupplierRunnerTransaction {
  const instantOrNull = (v: number | null) => (v === null ? null : String(v));
  return {
    ...transaction(sql, workspaceId),

    async noteBill(billId, n) {
      await sql.query(
        `update public.supplier_bills
            set waiting_for = $3, waiting_since = ${at("$4")}, told = $5::smallint,
                look_at = ${at("$6")}, limits_stopping = $7::text[]
         where workspace_id = $1 and id = $2`,
        [
          workspaceId,
          billId,
          n.waitingFor,
          instantOrNull(n.waitingSince),
          n.told,
          instantOrNull(n.lookAt),
          n.limitsStopping.length === 0 ? null : [...n.limitsStopping],
        ],
      );
    },

    async notify(n) {
      await sql.query("select app.notify_supplier($1, $2, $3, $4, $5)", [
        n.supplierId,
        n.billId,
        n.title,
        n.body,
        n.recorders,
      ]);
    },

    async paymentPayee(billId) {
      const rows = await sql.query<{ payee_id: string | null }>(
        `select n.payee_id::text from public.supplier_bill_attempts a
         join public.spend_intents n on n.id = a.intent_id
         where a.workspace_id = $1 and a.bill_id = $2
         order by a.attempt_no desc limit 1`,
        [workspaceId, billId],
      );
      return rows[0]?.payee_id ?? null;
    },

    async mayRecord(userId) {
      const rows = await sql.query(
        `select 1 from public.members
         where workspace_id = $1 and user_id = $2 and role in ('owner', 'payer')`,
        [workspaceId, userId],
      );
      return rows.length > 0;
    },

    async release(next, seen) {
      await sql.query(`select app.release_suppliers(${at("$1")}, ${at("$2")})`, [
        instantOrNull(next),
        instantOrNull(seen),
      ]);
    },
  };
}

/** `claim` runs outside any workspace through 0053's function; the rest in one, under RLS. */
export function postgresSupplierRunnerStore(db: Database): SupplierRunnerStore {
  return {
    async claim(limit, leaseMs, now) {
      const rows = await db.query<{ workspace_id: string; seen_ms: string | null }>(
        `select c.workspace_id::text, ${maybeMs("c.seen_next_run_at")} as seen_ms
         from app.claim_suppliers($1, $2, ${at("$3")}) c`,
        [limit, leaseMs, String(now)],
      );
      return rows.map((r): ClaimedWorkspace => ({
        workspaceId: WorkspaceId(r.workspace_id),
        seenNextRunAt: maybeInstant(r.seen_ms),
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

export function postgresSuppliersStore(db: Database): SuppliersStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
