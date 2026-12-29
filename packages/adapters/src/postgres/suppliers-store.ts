/**
 * Branches, suppliers and bills over Postgres (migration 0051), as ase_app
 * inside the member's workspace. The full account number is never read here.
 */
import type {
  BillRecord,
  BillStatus,
  BranchRecord,
  SupplierRecord,
  SuppliersStore,
  SuppliersTransaction,
} from "@ase/application";
import { invoiceKey, type LocalDay } from "@ase/domain";
import { approvalsScope } from "./approvals-store";
import { ms, toInstant } from "./intent-store";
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
}
const SUPPLIER = `select s.id::text, s.payee_id::text, p.status = 'disabled' as payee_removed, p.label, p.bank_code, p.account_last4,
    p.verified_name, s.added_by::text, ${ms("s.created_at")} as created_ms,
    ${maybeMs("s.stopped_at")} as stopped_ms, t.version, t.payee_id::text as terms_payee_id,
    t.weekly_allowance_minor::text, t.set_by::text, ${ms("t.created_at")} as terms_ms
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
}
const BILL = `select i.id::text, i.supplier_id::text, p.label as supplier_name, i.branch_id::text,
    b.name as branch_name, i.amount_minor::text, to_char(i.due_on, 'YYYY-MM-DD') as due_on,
    i.invoice_number, i.status, i.repeat_of::text, i.replaces_bill_id::text, i.recorded_by::text,
    ${ms("i.created_at")} as created_ms, i.cancelled_by::text,
    ${maybeMs("i.cancelled_at")} as cancelled_ms
  from public.supplier_bills i
  join public.suppliers s on s.id = i.supplier_id
  join public.payees p on p.id = s.payee_id
  left join public.branches b on b.id = i.branch_id
  where i.workspace_id = $1`;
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
           (workspace_id, supplier_id, version, payee_id, weekly_allowance_minor, set_by)
         values ($1, $2, $3, $4, $5::bigint, $6)`,
        [workspaceId, t.supplierId, t.version, t.payeeId, String(t.weeklyAllowanceMinor), t.setBy],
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

    async cancelledBills(limit) {
      const rows = await sql.query<BillRow>(
        `${BILL} and i.status = 'cancelled' order by i.cancelled_at desc, i.seq desc limit $2`,
        [workspaceId, limit],
      );
      return rows.map(bill);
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
           and i.status <> 'cancelled'`,
        [workspaceId, supplierId, invoiceKey(invoiceNumber)],
      );
      return rows[0]?.id ?? null;
    },

    async addBill({ facts, replacesBillId, recordedBy, key }) {
      const rows = await sql.query<{ id: string }>(
        `insert into public.supplier_bills
           (workspace_id, supplier_id, branch_id, amount_minor, due_on, invoice_number,
            replaces_bill_id, recorded_by, idempotency_key)
         values ($1, $2, $3, $4::bigint, $5::date, $6, $7, $8, $9) returning id::text`,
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
