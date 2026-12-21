/**
 * Ports for the console API (ADR 0018, 4.10; ADR 0016 rules 40, 44 to 48;
 * migrations 0019, 0020, 0026, 0027, 0029 and 0035). Every call names the
 * operator; the database checks they are one, and every write records an
 * admin_actions row in the same transaction (rule 47).
 */
import type { Instant } from "@ase/domain";
import type {
  KeyEnvironment,
  KeyRequestSource,
  KeyRequestState,
  KeyScope,
  MonthlyPayments,
} from "../developers/ports";
import type { Audience } from "../workspace/ports";

export interface ConsoleCursor<Id> {
  readonly at: Instant;
  readonly id: Id;
}

export interface ConsoleOverview {
  readonly workspaces: number;
  readonly paymentsToday: number;
  readonly waitingKeyRequests: number;
  readonly claudeMicroUsdToday: bigint;
}

export interface ConsoleWorkspace {
  readonly id: string;
  readonly name: string;
  readonly audience: Audience | null;
  readonly kind: KeyEnvironment;
  readonly members: number;
  readonly createdAt: Instant;
  readonly paused: boolean;
}

export interface ConsoleKeyRequest {
  readonly id: string;
  readonly source: KeyRequestSource;
  readonly workspaceId: string | null;
  readonly email: string;
  readonly name: string;
  readonly company: string | null;
  readonly purpose: string;
  readonly environment: KeyEnvironment;
  readonly scopes: readonly KeyScope[];
  readonly status: KeyRequestState;
  readonly createdAt: Instant;
  readonly decidedAt: Instant | null;
  readonly decisionNote: string | null;
  readonly keyId: string | null;
  /** The public page's answers (0044); null for requests asked in a workspace. */
  readonly framework: string | null;
  readonly monthlyPayments: MonthlyPayments | null;
  readonly callbackUrl: string | null;
}

export interface ConsolePlan {
  readonly audience: Audience;
  readonly monthlyPriceMinor: bigint;
  readonly perPaymentFeeMinor: bigint;
}

export interface ConsoleApiRequest {
  readonly id: string;
  readonly at: Instant;
  readonly workspaceId: string | null;
  readonly caller: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly errorCode: string | null;
  readonly durationMs: number;
}

export interface ConsoleAction {
  readonly id: string;
  readonly at: Instant;
  readonly action: string;
  readonly targetId: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

/** The five stages a payment shows in the console, as on the homes (0045). */
export const CONSOLE_PAYMENT_STAGES = [
  "waiting",
  "moving",
  "paid",
  "stopped",
  "needs_attention",
] as const;
export type ConsolePaymentStage = (typeof CONSOLE_PAYMENT_STAGES)[number];

/** How many payments a workspace has in each stage. No amounts. */
export interface ConsolePaymentCount {
  readonly workspaceId: string;
  readonly name: string;
  readonly kind: KeyEnvironment;
  readonly waiting: number;
  readonly moving: number;
  readonly paid: number;
  readonly stopped: number;
  readonly needsAttention: number;
}

/** One payment in the list: no amount, no payee name, no task (0045). */
export interface ConsolePayment {
  readonly id: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly kind: KeyEnvironment;
  readonly status: string;
  readonly stage: ConsolePaymentStage;
  readonly rail: "card" | "transfer" | "bill";
  readonly createdAt: Instant;
  /** A bank payee's last 4 digits; null for a bill or a card. */
  readonly accountLast4: string | null;
}

/** One payment opened with a logged reason: the amount and who is paid. */
export interface ConsoleOpenedPayment {
  readonly id: string;
  readonly workspaceId: string;
  readonly amountMinor: bigint;
  readonly currency: "NGN" | "USD";
  readonly rail: "card" | "transfer" | "bill";
  readonly payee:
    | {
        readonly kind: "bank_account";
        readonly label: string;
        readonly verifiedName: string;
        readonly bankCode: string;
        readonly accountNumber: string;
      }
    | {
        readonly kind: "biller";
        readonly label: string;
        readonly billerId: string;
        readonly customerRef: string;
      }
    | null;
  readonly merchant: string | null;
}

/** What a console write answers. The database's own words go in `message`. */
export type ConsoleWrite =
  | { readonly kind: "done" }
  | { readonly kind: "not_operator" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "invalid"; readonly message: string };

export interface ConsoleStore {
  /** Null when the person isn't an operator. The database checks the level again. */
  startSession(operatorId: string, aal: "aal2"): Promise<{ id: string; startedAt: Instant } | null>;
  /** False once the session has ended, timed out, or isn't theirs (rule 46). */
  touchSession(sessionId: string, operatorId: string): Promise<boolean>;
  endSession(sessionId: string, operatorId: string): Promise<boolean>;

  overview(operatorId: string, dayStart: Instant): Promise<ConsoleOverview>;
  workspaces(
    operatorId: string,
    id: string | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ): Promise<readonly ConsoleWorkspace[]>;
  setAudience(
    operatorId: string,
    workspaceId: string,
    audience: Audience,
    reason: string,
  ): Promise<ConsoleWrite>;
  keyRequests(
    operatorId: string,
    status: KeyRequestState | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ): Promise<readonly ConsoleKeyRequest[]>;
  keyRequest(operatorId: string, id: string): Promise<ConsoleKeyRequest | null>;
  decideKeyRequest(
    operatorId: string,
    id: string,
    approve: boolean,
    workspaceId: string | null,
    note: string | null,
  ): Promise<ConsoleWrite>;
  plans(): Promise<readonly ConsolePlan[]>;
  setPlan(operatorId: string, plan: ConsolePlan, reason: string): Promise<ConsoleWrite>;
  apiRequests(
    operatorId: string,
    workspaceId: string | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ): Promise<readonly ConsoleApiRequest[]>;
  actions(
    operatorId: string,
    before: ConsoleCursor<string> | null,
    limit: number,
  ): Promise<readonly ConsoleAction[]>;
  paymentCounts(operatorId: string, since: Instant): Promise<readonly ConsolePaymentCount[]>;
  payments(
    operatorId: string,
    workspaceId: string | null,
    stage: ConsolePaymentStage | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ): Promise<readonly ConsolePayment[]>;
  /** Writes the reason to admin_actions in the same transaction as the read. */
  openPayment(
    operatorId: string,
    id: string,
    reason: string,
  ): Promise<
    | Exclude<ConsoleWrite, { kind: "done" }>
    | { readonly kind: "opened"; readonly payment: ConsoleOpenedPayment }
  >;
}
