/**
 * Reading payments (ADR 0018, 4.5):
 *   listPayments  every intent, newest first, filtered by state, payee and day
 *   getPayment    one intent with its decisions, answers, rails and receipt
 *
 * Owners, approvers, payers and finance viewers read them. Developers
 * don't: they see agents and keys, not money (ADR 0016 roles).
 */
import { IntentId, type SealedEntry, type WorkspaceId } from "@ase/domain";
import type { HeldPaymentRecord } from "../approvals/ports";
import type { IntentDetail } from "../member/member";
import { getIntentDetail } from "../member/member";
import type { InboxCursor, Member, MemberStore } from "../member/ports";
import type { ExecutionStore } from "../rails/ports";
import type { Clock, StoredIntent } from "../ports";
import type { PaymentFilter, PaymentsStore, StatusTotal } from "./ports";

export const PAYMENTS_PAGE_MAX = 50;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type ListPaymentsOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "bad_range" }
  | {
      readonly kind: "page";
      readonly items: readonly HeldPaymentRecord[];
      readonly next: InboxCursor | null;
    };

const readsPayments = (member: Member) => member.role !== "developer";

export function listPayments(store: PaymentsStore) {
  return async (
    member: Member,
    filter: PaymentFilter,
    before: InboxCursor | null,
    limit: number,
  ): Promise<ListPaymentsOutcome> => {
    if (!readsPayments(member)) return { kind: "forbidden" };
    const { fromDay, toDay } = filter;
    if ((fromDay !== null && !DAY.test(fromDay)) || (toDay !== null && !DAY.test(toDay))) {
      return { kind: "bad_range" };
    }
    // Same-shape dates compare as text.
    if (fromDay !== null && toDay !== null && fromDay > toDay) return { kind: "bad_range" };
    const size = Math.min(Math.max(Math.trunc(limit), 1), PAYMENTS_PAGE_MAX);
    // One extra row says whether another page exists.
    const rows = await store.inWorkspace(member.workspaceId, (tx) =>
      tx.list(filter, before, size + 1),
    );
    const items = rows.slice(0, size);
    const last = items.at(-1);
    const next =
      rows.length > size && last !== undefined
        ? { createdAt: last.intent.createdAt, id: last.intent.id }
        : null;
    return { kind: "page", items, next };
  };
}

/** What the receipt says, in short; the full text is GET /v1/member/receipts/{id}. */
export interface ReceiptSummary {
  /** The receipt's own place in the workspace chain: its number. */
  readonly seq: bigint;
  /** The receipt and any addenda. */
  readonly entries: number;
  /** The newest entry's hash: what verify checks against. */
  readonly head: string;
  readonly keyIds: readonly string[];
}

export interface PaymentDetail extends IntentDetail {
  readonly record: HeldPaymentRecord;
  /** Null until the seal job has run for a finished payment. */
  readonly receipt: ReceiptSummary | null;
}

export type GetPaymentOutcome =
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "found"; readonly payment: PaymentDetail };

export interface GetPaymentDeps {
  readonly payments: PaymentsStore;
  readonly members: MemberStore;
  readonly execution: ExecutionStore;
  /** This intent's sealed entries, or null when it isn't in the workspace. */
  readonly receiptOf: (
    workspaceId: WorkspaceId,
    intentId: IntentId,
  ) => Promise<{ readonly entries: readonly SealedEntry[] } | null>;
}

export function getPayment(deps: GetPaymentDeps) {
  const detail = getIntentDetail({ members: deps.members, execution: deps.execution });
  return async (member: Member, intentId: string): Promise<GetPaymentOutcome> => {
    if (!readsPayments(member)) return { kind: "forbidden" };
    const record = await deps.payments.inWorkspace(member.workspaceId, (tx) => tx.one(intentId));
    if (record === null) return { kind: "not_found" };
    const story = await detail(member, intentId);
    if (story === null) return { kind: "not_found" };
    const sealed = await deps.receiptOf(member.workspaceId, IntentId(intentId));
    const entries = sealed?.entries ?? [];
    const first = entries[0];
    const last = entries.at(-1);
    const receipt =
      first === undefined || last === undefined
        ? null
        : {
            seq: first.seq,
            entries: entries.length,
            head: last.hash,
            keyIds: [...new Set(entries.map((e) => e.keyId))],
          };
    return { kind: "found", payment: { ...story, record, receipt } };
  };
}

// --- The homes' figures (unit 38) ---------------------------------------------

type Status = StoredIntent["status"];

/**
 * Which stage each status belongs to. A home shows money in four places:
 * paid, waiting for a person, on its way, and stuck. Everything else stopped.
 */
export const STAGE_OF: Readonly<
  Record<Status, "paid" | "waiting" | "moving" | "attention" | "stopped">
> = {
  submitted: "moving",
  evaluating: "moving",
  awaiting_approval: "waiting",
  approved: "moving",
  funding: "moving",
  card_issued: "moving",
  sending: "moving",
  confirming: "moving",
  settled: "paid",
  needs_attention: "attention",
  blocked: "stopped",
  rejected: "stopped",
  expired: "stopped",
  failed: "stopped",
  voided: "stopped",
};

const statusesIn = (stage: string): Status[] =>
  (Object.keys(STAGE_OF) as Status[]).filter((s) => STAGE_OF[s] === stage);

export interface StageLine {
  readonly currency: "NGN" | "USD";
  readonly count: number;
  readonly totalMinor: bigint;
}
export interface PaidLine extends StageLine {
  /** Null when a dollar payment in the line has no locked price. */
  readonly nairaMinor: bigint | null;
}

export interface PaymentsSummary {
  readonly period: "week" | "month";
  readonly fromDay: string;
  readonly toDay: string;
  readonly timezone: string;
  readonly paid: readonly PaidLine[];
  readonly waiting: readonly StageLine[];
  readonly moving: readonly StageLine[];
  readonly attention: readonly StageLine[];
  readonly stopped: number;
}

export type SummarisePaymentsOutcome =
  { readonly kind: "forbidden" } | { readonly kind: "summary"; readonly summary: PaymentsSummary };

/** Adds lines of one stage by currency, naira first. */
function byCurrency(lines: readonly StatusTotal[]): PaidLine[] {
  const out = new Map<
    "NGN" | "USD",
    { count: number; total: bigint; naira: bigint; missing: number }
  >();
  for (const l of lines) {
    const sum = out.get(l.currency) ?? { count: 0, total: 0n, naira: 0n, missing: 0 };
    sum.count += l.count;
    sum.total += l.amountMinor;
    sum.naira += l.nairaMinor;
    sum.missing += l.nairaMissing;
    out.set(l.currency, sum);
  }
  return (["NGN", "USD"] as const)
    .filter((c) => (out.get(c)?.count ?? 0) > 0)
    .map((currency) => {
      const s = out.get(currency)!;
      return {
        currency,
        count: s.count,
        totalMinor: s.total,
        nairaMinor: s.missing > 0 ? null : s.naira,
      };
    });
}

const plain = (lines: PaidLine[]): StageLine[] =>
  lines.map(({ currency, count, totalMinor }) => ({ currency, count, totalMinor }));

export function summarisePayments(store: PaymentsStore, clock: Clock) {
  return async (member: Member, period: "week" | "month"): Promise<SummarisePaymentsOutcome> => {
    if (!readsPayments(member)) return { kind: "forbidden" };
    const open = [...statusesIn("waiting"), ...statusesIn("moving"), ...statusesIn("attention")];
    const t = await store.inWorkspace(member.workspaceId, (tx) =>
      tx.totals(period, clock.now(), open, statusesIn("stopped")),
    );
    const of = (stage: string) => t.open.filter((l) => STAGE_OF[l.status] === stage);
    return {
      kind: "summary",
      summary: {
        period,
        fromDay: t.fromDay,
        toDay: t.toDay,
        timezone: t.timezone,
        paid: byCurrency(t.settled),
        waiting: plain(byCurrency(of("waiting"))),
        moving: plain(byCurrency(of("moving"))),
        attention: plain(byCurrency(of("attention"))),
        stopped: t.stoppedInWindow,
      },
    };
  };
}
