/**
 * Payees over Postgres, for people (ADR 0018, 4.5). Bank account payees
 * only; billers are added another way. The full account number goes in on
 * insert and is compared in SQL, but no query here returns it (ADR 0004,
 * A10). Inserting with replaces_payee_id lets migration 0022 disable the old
 * payee and record the change.
 */
import type { PayeeRecord, PayeesStore, PayeesTransaction } from "@ase/application";
import { PayeeId, type PayeeStatus } from "@ase/domain";
import { approvalsScope } from "./approvals-store";
import { ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PayeeRow {
  id: string;
  label: string;
  bank_code: string;
  account_last4: string;
  verified_name: string;
  status: PayeeStatus;
  active_from: string;
  created_at: string;
  replaces_payee_id: string | null;
}

const COLUMNS = `p.id, p.label, p.bank_code, p.account_last4, p.verified_name, p.status,
  ${ms("p.active_from")} as active_from, ${ms("p.created_at")} as created_at, p.replaces_payee_id`;

const record = (r: PayeeRow): PayeeRecord => ({
  id: PayeeId(r.id),
  label: r.label,
  bankCode: r.bank_code,
  accountLast4: r.account_last4,
  verifiedName: r.verified_name,
  status: r.status,
  activeFrom: toInstant(r.active_from),
  createdAt: toInstant(r.created_at),
  replacesPayeeId: r.replaces_payee_id === null ? null : PayeeId(r.replaces_payee_id),
});

const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

function transaction(sql: Sql, workspaceId: string): PayeesTransaction {
  return {
    async live() {
      const rows = await sql.query<PayeeRow>(
        `select ${COLUMNS} from public.payees p
         where p.workspace_id = $1 and p.kind = 'bank_account' and p.status <> 'disabled'
         order by p.created_at desc, p.id desc`,
        [workspaceId],
      );
      return rows.map(record);
    },

    async one(id) {
      if (!UUID.test(id)) return null;
      const rows = await sql.query<PayeeRow>(
        `select ${COLUMNS} from public.payees p
         where p.workspace_id = $1 and p.id = $2 and p.kind = 'bank_account'`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : record(rows[0]);
    },

    async sameDetails(id, bankCode, accountNumber) {
      if (!UUID.test(id)) return false;
      const rows = await sql.query<{ same: boolean }>(
        `select exists (select 1 from public.payees p
           where p.workspace_id = $1 and p.id = $2 and p.bank_code = $3
             and p.account_number = $4) as same`,
        [workspaceId, id, bankCode, accountNumber],
      );
      return rows[0]?.same === true;
    },

    async bankChangeHoldHours() {
      const rows = await sql.query<{ hours: number }>(
        `select l.bank_change_hold_hours as hours from public.approval_ladders l
         where l.workspace_id = $1 order by l.version desc limit 1`,
        [workspaceId],
      );
      // Every workspace has a ladder (0022); 24 is its floor and default.
      return rows[0]?.hours ?? 24;
    },

    async add(p) {
      // A savepoint, so a refused insert leaves the transaction usable.
      await sql.query("savepoint payee_add");
      try {
        const rows = await sql.query<PayeeRow>(
          `insert into public.payees as p
             (workspace_id, kind, label, bank_code, account_number, verified_name,
              added_by, replaces_payee_id, active_from)
           values ($1, 'bank_account', $2, $3, $4, $5, $6, $7, now())
           returning ${COLUMNS}`,
          [
            workspaceId,
            p.label,
            p.bankCode,
            p.accountNumber,
            p.verifiedName,
            p.addedBy,
            p.replaces,
          ],
        );
        await sql.query("release savepoint payee_add");
        return { kind: "added", payee: record(rows[0] as PayeeRow) };
      } catch (error) {
        await sql.query("rollback to savepoint payee_add");
        // One live payee per account (0004), one replacement per payee (0022).
        if (codeOf(error) === "23505") return { kind: "duplicate" };
        throw error;
      }
    },
  };
}

export function postgresPayeesStore(db: Database): PayeesStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}
