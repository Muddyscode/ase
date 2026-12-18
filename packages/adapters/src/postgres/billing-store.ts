/**
 * The plan and invoices over Postgres (ADR 0018, 4.8; migration 0026). The
 * API connects as ase_app, which RLS keeps to one workspace; every query
 * also names the workspace. Reading only.
 */
import {
  AUDIENCES,
  INVOICE_STATUSES,
  type Audience,
  type BillingStore,
  type BillingTransaction,
  type InvoiceRecord,
  type InvoiceStatus,
} from "@ase/application";
import { approvalsScope } from "./approvals-store";
import { ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

interface InvoiceRow {
  id: string;
  period: string;
  plan_audience: string;
  monthly_price_minor: string;
  per_payment_fee_minor: string;
  settled_payments: number;
  fees_minor: string;
  total_minor: string;
  status: string;
  issued_at: string | null;
  paid_at: string | null;
}

const isAudience = (a: string): a is Audience => (AUDIENCES as readonly string[]).includes(a);
const isStatus = (s: string): s is InvoiceStatus =>
  (INVOICE_STATUSES as readonly string[]).includes(s);

const record = (r: InvoiceRow): InvoiceRecord => {
  if (!isAudience(r.plan_audience) || !isStatus(r.status)) {
    throw new Error(`invoice ${r.id} has an unknown audience or status`);
  }
  return {
    id: r.id,
    period: r.period,
    audience: r.plan_audience,
    monthlyPriceMinor: BigInt(r.monthly_price_minor),
    perPaymentFeeMinor: BigInt(r.per_payment_fee_minor),
    settledPayments: r.settled_payments,
    feesMinor: BigInt(r.fees_minor),
    totalMinor: BigInt(r.total_minor),
    status: r.status,
    issuedAt: r.issued_at === null ? null : toInstant(r.issued_at),
    paidAt: r.paid_at === null ? null : toInstant(r.paid_at),
  };
};

const INVOICE_COLUMNS = `i.id, to_char(i.period, 'YYYY-MM-DD') as period, i.plan_audience,
  i.monthly_price_minor::text, i.per_payment_fee_minor::text, i.settled_payments,
  i.fees_minor::text, i.total_minor::text, i.status,
  case when i.issued_at is null then null else ${ms("i.issued_at")} end as issued_at,
  case when i.paid_at is null then null else ${ms("i.paid_at")} end as paid_at`;

function transaction(sql: Sql, workspaceId: string): BillingTransaction {
  return {
    async audience() {
      const rows = await sql.query<{ audience: string | null }>(
        "select audience from public.workspaces where id = $1",
        [workspaceId],
      );
      const audience = rows[0]?.audience ?? null;
      if (audience !== null && !isAudience(audience)) {
        throw new Error(`workspace ${workspaceId} has an unknown audience`);
      }
      return audience;
    },

    async plan(audience) {
      const rows = await sql.query<{
        monthly_price_minor: string;
        per_payment_fee_minor: string;
      }>(
        `select monthly_price_minor::text, per_payment_fee_minor::text
         from public.plans where audience = $1`,
        [audience],
      );
      const row = rows[0];
      return row === undefined
        ? null
        : {
            audience,
            monthlyPriceMinor: BigInt(row.monthly_price_minor),
            perPaymentFeeMinor: BigInt(row.per_payment_fee_minor),
          };
    },

    async invoices(before, limit) {
      const rows = await sql.query<InvoiceRow>(
        `select ${INVOICE_COLUMNS} from public.invoices i
         where i.workspace_id = $1 and ($2::date is null or i.period < $2::date)
         order by i.period desc
         limit $3`,
        [workspaceId, before, limit],
      );
      return rows.map(record);
    },

    async invoice(id) {
      const rows = await sql.query<InvoiceRow>(
        `select ${INVOICE_COLUMNS} from public.invoices i
         where i.workspace_id = $1 and i.id = $2::uuid`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : record(rows[0]);
    },
  };
}

export function postgresBillingStore(db: Database): BillingStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
