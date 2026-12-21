/**
 * The console over Postgres (ADR 0018, 4.10; migrations 0019, 0020, 0026,
 * 0027, 0029 and 0035). The API connects as ase_app, so every read and
 * write goes through a security-definer function that checks the caller
 * is an operator first and records the writes in admin_actions (rule 47).
 * Each write runs alone in its own transaction, so a refusal needs no
 * savepoint: its error code becomes the answer.
 */
import {
  AUDIENCES,
  KEY_ENVIRONMENTS,
  KEY_REQUEST_SOURCES,
  MONTHLY_PAYMENT_BANDS,
  type MonthlyPayments,
  KEY_REQUEST_STATES,
  KEY_SCOPES,
  type Audience,
  type ConsoleAction,
  type ConsoleApiRequest,
  type ConsoleCursor,
  type ConsoleKeyRequest,
  CONSOLE_PAYMENT_STAGES,
  type ConsoleOpenedPayment,
  type ConsolePayment,
  type ConsolePaymentCount,
  type ConsolePaymentStage,
  type ConsolePlan,
  type ConsoleStore,
  type ConsoleWorkspace,
  type ConsoleWrite,
  type KeyEnvironment,
  type KeyRequestSource,
  type KeyRequestState,
  type KeyScope,
} from "@ase/application";
import { instant, type Instant } from "@ase/domain";
import type { Database } from "./sql";

const errorOf = (error: unknown): { code: string | null; message: string } => {
  const e = error as { code?: unknown; message?: unknown } | null;
  return {
    code: typeof e?.code === "string" ? e.code : null,
    message: typeof e?.message === "string" ? e.message : "",
  };
};

const oneOf =
  <T extends string>(values: readonly T[], what: string) =>
  (v: string): T => {
    if (!(values as readonly string[]).includes(v)) throw new Error(`unknown ${what} ${v}`);
    return v as T;
  };
const audienceOf = oneOf<Audience>(AUDIENCES, "audience");
const environmentOf = oneOf<KeyEnvironment>(KEY_ENVIRONMENTS, "environment");
const sourceOf = oneOf<KeyRequestSource>(KEY_REQUEST_SOURCES, "key request source");
const bandOf = oneOf<MonthlyPayments>(MONTHLY_PAYMENT_BANDS, "monthly payments band");
const stateOf = oneOf<KeyRequestState>(KEY_REQUEST_STATES, "key request status");
const scopeOf = oneOf<KeyScope>(KEY_SCOPES, "scope");
const stageOf = oneOf<ConsolePaymentStage>(CONSOLE_PAYMENT_STAGES, "payment stage");
const railOf = oneOf<"card" | "transfer" | "bill">(["card", "transfer", "bill"], "rail");
const currencyOf = oneOf<"NGN" | "USD">(["NGN", "USD"], "currency");

interface OpenedRow {
  id: string;
  workspace_id: string;
  amount_minor: string;
  currency: string;
  rail: string;
  payee_kind: string | null;
  payee_label: string | null;
  verified_name: string | null;
  bank_code: string | null;
  account_number: string | null;
  biller_id: string | null;
  customer_ref: string | null;
  merchant: string | null;
}

const opened = (r: OpenedRow): ConsoleOpenedPayment => ({
  id: r.id,
  workspaceId: r.workspace_id,
  amountMinor: BigInt(r.amount_minor),
  currency: currencyOf(r.currency),
  rail: railOf(r.rail),
  payee:
    r.payee_kind === "bank_account"
      ? {
          kind: "bank_account",
          label: r.payee_label ?? "",
          verifiedName: r.verified_name ?? "",
          bankCode: r.bank_code ?? "",
          accountNumber: r.account_number ?? "",
        }
      : r.payee_kind === "biller"
        ? {
            kind: "biller",
            label: r.payee_label ?? "",
            billerId: r.biller_id ?? "",
            customerRef: r.customer_ref ?? "",
          }
        : null,
  merchant: r.merchant,
});

const at = (ms: string): Instant => instant(Number(ms));
const cursor = <Id>(before: ConsoleCursor<Id> | null) =>
  before === null ? [null, null] : [String(before.at), before.id];

/** The database's refusals, by code. Anything else is a fault and throws. */
async function write(run: () => Promise<unknown>): Promise<ConsoleWrite> {
  try {
    await run();
    return { kind: "done" };
  } catch (error) {
    const { code, message } = errorOf(error);
    switch (code) {
      case "42501":
        return { kind: "not_operator" };
      case "P0002":
        return { kind: "not_found" };
      case "P0001":
        return { kind: "conflict", message };
      case "22023":
        return { kind: "invalid", message };
      case null:
      default:
        throw error;
    }
  }
}

/** A read by someone who isn't an operator answers nothing, not an error. */
async function read<T>(run: () => Promise<T>, nothing: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (errorOf(error).code === "42501") return nothing;
    throw error;
  }
}

interface WorkspaceRow {
  id: string;
  name: string;
  audience: string | null;
  kind: string;
  members: string | number;
  created_ms: string;
  paused: boolean | null;
}

interface KeyRequestRow {
  id: string;
  source: string;
  workspace_id: string | null;
  email: string;
  name: string;
  company: string | null;
  use_case: string;
  environment: string;
  scopes: string[];
  status: string;
  created_ms: string;
  decided_ms: string | null;
  decision_note: string | null;
  key_id: string | null;
  framework: string | null;
  monthly_payments: string | null;
  callback_url: string | null;
}

const keyRequest = (r: KeyRequestRow): ConsoleKeyRequest => ({
  id: r.id,
  source: sourceOf(r.source),
  workspaceId: r.workspace_id,
  email: r.email,
  name: r.name,
  company: r.company,
  purpose: r.use_case,
  environment: environmentOf(r.environment),
  scopes: r.scopes.map(scopeOf),
  status: stateOf(r.status),
  createdAt: at(r.created_ms),
  decidedAt: r.decided_ms === null ? null : at(r.decided_ms),
  decisionNote: r.decision_note,
  keyId: r.key_id,
  framework: r.framework,
  monthlyPayments: r.monthly_payments === null ? null : bandOf(r.monthly_payments),
  callbackUrl: r.callback_url,
});

export function postgresConsoleStore(db: Database): ConsoleStore {
  const keyRequests = (
    operatorId: string,
    id: string | null,
    status: KeyRequestState | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ) =>
    read(async () => {
      const rows = await db.query<KeyRequestRow>(
        "select * from app.console_key_requests($1, $2, $3, $4, $5, $6)",
        [operatorId, id, status, ...cursor(before), limit],
      );
      return rows.map(keyRequest);
    }, [] as ConsoleKeyRequest[]);

  return {
    // One statement, outside a transaction of ours: a refusal must not
    // leave a transaction aborted. started_at defaults to now(), the same
    // instant as now() here, and ase_app can't read operator_sessions.
    startSession: async (operatorId, aal) => {
      try {
        const [row] = await db.query<{ id: string; started_ms: string }>(
          `select app.start_operator_session($1, $2) as id,
                  floor(extract(epoch from now()) * 1000)::bigint::text as started_ms`,
          [operatorId, aal],
        );
        if (row === undefined) throw new Error("starting a console session answered no row");
        return { id: row.id, startedAt: at(row.started_ms) };
      } catch (error) {
        if (errorOf(error).code === "42501") return null;
        throw error;
      }
    },

    touchSession: async (sessionId, operatorId) => {
      const [row] = await db.query<{ live: boolean }>(
        "select app.touch_operator_session($1, $2) as live",
        [sessionId, operatorId],
      );
      return row?.live === true;
    },

    endSession: async (sessionId, operatorId) => {
      const [row] = await db.query<{ ended: boolean }>(
        "select app.end_operator_session($1, $2) as ended",
        [sessionId, operatorId],
      );
      return row?.ended === true;
    },

    overview: async (operatorId, dayStart) => {
      const [row] = await db.query<{
        workspaces: string | number;
        payments_today: string | number;
        waiting_key_requests: string | number;
        claude_micro_usd_today: string | number;
      }>("select * from app.console_overview($1, to_timestamp($2::bigint / 1000.0))", [
        operatorId,
        String(dayStart),
      ]);
      if (row === undefined) throw new Error("the console overview answered no row");
      return {
        workspaces: Number(row.workspaces),
        paymentsToday: Number(row.payments_today),
        waitingKeyRequests: Number(row.waiting_key_requests),
        claudeMicroUsdToday: BigInt(row.claude_micro_usd_today),
      };
    },

    workspaces: (operatorId, id, before, limit) =>
      read(async () => {
        const rows = await db.query<WorkspaceRow>(
          "select * from app.console_workspaces($1, $2, $3, $4, $5)",
          [operatorId, id, ...cursor(before), limit],
        );
        return rows.map((r): ConsoleWorkspace => ({
          id: r.id,
          name: r.name,
          audience: r.audience === null ? null : audienceOf(r.audience),
          kind: environmentOf(r.kind),
          members: Number(r.members),
          createdAt: at(r.created_ms),
          paused: r.paused === true,
        }));
      }, [] as ConsoleWorkspace[]),

    setAudience: (operatorId, workspaceId, audience, reason) =>
      write(() =>
        db.query("select app.admin_set_audience($1, $2, $3, $4)", [
          operatorId,
          workspaceId,
          audience,
          reason,
        ]),
      ),

    keyRequests: (operatorId, status, before, limit) =>
      keyRequests(operatorId, null, status, before, limit),

    keyRequest: async (operatorId, id) =>
      (await keyRequests(operatorId, id, null, null, 1))[0] ?? null,

    decideKeyRequest: (operatorId, id, approve, workspaceId, note) =>
      write(() =>
        db.query("select app.admin_decide_key_request($1, $2, $3, $4, $5)", [
          operatorId,
          id,
          approve,
          workspaceId,
          note,
        ]),
      ),

    plans: async () => {
      const rows = await db.query<{
        audience: string;
        monthly_price_minor: string | number;
        per_payment_fee_minor: string | number;
      }>(
        `select audience, monthly_price_minor::text, per_payment_fee_minor::text
           from public.plans order by array_position(array['household', 'founder', 'business'], audience)`,
      );
      return rows.map((r): ConsolePlan => ({
        audience: audienceOf(r.audience),
        monthlyPriceMinor: BigInt(r.monthly_price_minor),
        perPaymentFeeMinor: BigInt(r.per_payment_fee_minor),
      }));
    },

    setPlan: (operatorId, plan, reason) =>
      write(() =>
        db.query("select app.admin_set_plan($1, $2, $3::bigint, $4::bigint, $5)", [
          operatorId,
          plan.audience,
          plan.monthlyPriceMinor.toString(),
          plan.perPaymentFeeMinor.toString(),
          reason,
        ]),
      ),

    apiRequests: (operatorId, workspaceId, before, limit) =>
      read(async () => {
        const rows = await db.query<{
          id: string | number;
          at_ms: string;
          workspace_id: string | null;
          caller: string;
          method: string;
          path: string;
          status: number;
          error_code: string | null;
          duration_ms: number;
        }>("select * from app.console_api_requests($1, $2, $3, $4::bigint, $5)", [
          operatorId,
          workspaceId,
          ...cursor(before),
          limit,
        ]);
        return rows.map((r): ConsoleApiRequest => ({
          id: String(r.id),
          at: at(r.at_ms),
          workspaceId: r.workspace_id,
          caller: r.caller,
          method: r.method,
          path: r.path,
          status: Number(r.status),
          errorCode: r.error_code,
          durationMs: Number(r.duration_ms),
        }));
      }, [] as ConsoleApiRequest[]),

    actions: (operatorId, before, limit) =>
      read(async () => {
        const rows = await db.query<{
          id: string;
          at_ms: string;
          action: string;
          target_id: string | null;
          details: Record<string, unknown> | string;
        }>("select * from app.console_actions($1, $2, $3, $4)", [
          operatorId,
          ...cursor(before),
          limit,
        ]);
        return rows.map((r): ConsoleAction => ({
          id: r.id,
          at: at(r.at_ms),
          action: r.action,
          targetId: r.target_id,
          details:
            typeof r.details === "string"
              ? (JSON.parse(r.details) as Record<string, unknown>)
              : r.details,
        }));
      }, [] as ConsoleAction[]),

    paymentCounts: (operatorId, since) =>
      read(async () => {
        const rows = await db.query<{
          workspace_id: string;
          name: string;
          kind: string;
          waiting: string | number;
          moving: string | number;
          paid: string | number;
          stopped: string | number;
          needs_attention: string | number;
        }>("select * from app.console_payment_counts($1, to_timestamp($2::bigint / 1000.0))", [
          operatorId,
          String(since),
        ]);
        return rows.map((r): ConsolePaymentCount => ({
          workspaceId: r.workspace_id,
          name: r.name,
          kind: environmentOf(r.kind),
          waiting: Number(r.waiting),
          moving: Number(r.moving),
          paid: Number(r.paid),
          stopped: Number(r.stopped),
          needsAttention: Number(r.needs_attention),
        }));
      }, [] as ConsolePaymentCount[]),

    payments: (operatorId, workspaceId, stage, before, limit) =>
      read(async () => {
        const rows = await db.query<{
          id: string;
          workspace_id: string;
          workspace_name: string;
          kind: string;
          status: string;
          stage: string;
          rail: string;
          created_ms: string;
          account_last4: string | null;
        }>("select * from app.console_payments($1, $2, $3, $4, $5, $6)", [
          operatorId,
          workspaceId,
          stage,
          ...cursor(before),
          limit,
        ]);
        return rows.map((r): ConsolePayment => ({
          id: r.id,
          workspaceId: r.workspace_id,
          workspaceName: r.workspace_name,
          kind: environmentOf(r.kind),
          status: r.status,
          stage: stageOf(r.stage),
          rail: railOf(r.rail),
          createdAt: at(r.created_ms),
          accountLast4: r.account_last4,
        }));
      }, [] as ConsolePayment[]),

    // One statement: the log row and the read commit together, or neither.
    openPayment: async (operatorId, id, reason) => {
      let rows: OpenedRow[] = [];
      const out = await write(async () => {
        rows = await db.query<OpenedRow>("select * from app.console_open_payment($1, $2, $3)", [
          operatorId,
          id,
          reason,
        ]);
      });
      if (out.kind !== "done") return out;
      const [row] = rows;
      if (row === undefined) return { kind: "not_found" };
      return { kind: "opened", payment: opened(row) };
    },
  };
}
