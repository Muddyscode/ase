/**
 * Ports for a person's notices in one workspace (ADR 0016 rules 30 and 31;
 * ADR 0018, 4.7; migration 0025). Every read and write is about the asking
 * person's own notices: nobody reads another person's.
 */
import type { Instant, WorkspaceId } from "@ase/domain";

export const NOTICE_KINDS = [
  "approval_waiting",
  "daily_summary",
  "payment_problem",
  "product_news",
  "repeating_payment",
  "supplier_bill",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface NoticeRecord {
  readonly id: string;
  readonly kind: NoticeKind;
  readonly title: string;
  readonly body: string;
  /** The payment it is about, for approvals waiting and payment problems. */
  readonly intentId: string | null;
  /** The repeating payment it is about (migration 0043). */
  readonly repeatingId: string | null;
  /** The supplier and bill it is about (migration 0053). */
  readonly supplierId: string | null;
  readonly billId: string | null;
  readonly createdAt: Instant;
  readonly readAt: Instant | null;
}

/** Newest first: the next page starts before this notice. */
export interface NoticeCursor {
  readonly createdAt: Instant;
  readonly id: string;
}

/** The switches (rule 30; repeating payments, 0043). No saved row: the defaults. */
export interface NoticePreferences {
  readonly approvalsWaiting: boolean;
  readonly dailySummary: boolean;
  readonly paymentProblems: boolean;
  readonly productNews: boolean;
  readonly repeatingPayments: boolean;
}

export const DEFAULT_NOTICE_PREFERENCES: NoticePreferences = Object.freeze({
  approvalsWaiting: true,
  dailySummary: true,
  paymentProblems: true,
  productNews: false,
  repeatingPayments: true,
});

export interface NoticesTransaction {
  /** This person's notices, newest first, before the cursor, at most `limit`. */
  list(userId: string, before: NoticeCursor | null, limit: number): Promise<NoticeRecord[]>;
  unread(userId: string): Promise<number>;
  /** Marks unread ones read: these ids, or all with null. How many changed. */
  markRead(userId: string, ids: readonly string[] | null): Promise<number>;
  /** Saved choices, or null when this person never changed them. */
  preferences(userId: string): Promise<NoticePreferences | null>;
  savePreferences(userId: string, next: NoticePreferences): Promise<NoticePreferences>;
}

export interface NoticesStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: NoticesTransaction) => Promise<T>): Promise<T>;
}
