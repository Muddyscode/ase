/**
 * Receipts (ADR 0011): what a sealed entry says, the exact bytes its hash
 * covers, when one is due, and the check of a whole chain.
 *
 * Pure. Hashing and signature checks are passed in, because the domain
 * imports nothing.
 */
import type { IntentStatus } from "../intent/intent";
import { canonicalJson, parseCanonical, type CanonicalValue } from "./canonical";

export const RECEIPT_SCHEMA = "ase.receipt/1";
/** Domain separation: an Àṣẹ receipt hash is never any other SHA-256 in the system. */
export const RECEIPT_HASH_PREFIX = "ase-receipt-v1\n";

export type ReceiptKind = "receipt" | "addendum";

/** Statuses that end in a receipt (ADR 0011, 2.5). needs_attention is a question, not an outcome. */
export const RECEIPT_STATUSES: readonly IntentStatus[] = [
  "blocked",
  "rejected",
  "expired",
  "failed",
  "voided",
  "settled",
];

export const isReceiptStatus = (s: IntentStatus): boolean => RECEIPT_STATUSES.includes(s);

// --- Facts: what the receipt records ------------------------------------------

export interface ReceiptPayeeFacts {
  readonly id: string;
  readonly kind: "bank_account" | "biller";
  readonly label: string;
  readonly accountLast4: string | null;
  readonly billerId: string | null;
  /** Shown only as its last 4 characters. */
  readonly customerRef: string | null;
}

/** Only what never changes: a receipt's facts are read again to verify it. */
export interface ReceiptBillFacts {
  readonly id: string;
  readonly branch: string | null;
  readonly invoiceNumber: string | null;
  readonly dueOn: string;
  /** The person's id, not their name: a name can change. */
  readonly recordedBy: string;
  /** What the owner allowed this supplier a week when the payment was made. */
  readonly weeklyAllowanceMinor: bigint;
  /** What the agent had paid it that week with nobody asked, with this payment. */
  readonly weekUsedMinor: bigint;
}

export interface ReceiptFacts {
  readonly intent: {
    readonly id: string;
    readonly agentId: string;
    readonly mandateId: string;
    readonly mandateVersion: number;
    readonly rail: string;
    readonly origin: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly merchant: string | null;
    readonly task: string;
    readonly reason: string;
    /** ISO 8601. */
    readonly submittedAt: string;
    /**
     * An owner's yes past some limits, for one repeating payment date (unit
     * 61): which limits, and who. Left out of the receipt when there is none,
     * so earlier receipts read the same.
     */
    readonly ownerPass?: { readonly limits: readonly string[]; readonly by: string } | null;
  };
  /**
   * The supplier's bill it paid (ADR 0021, rule 20). Left out of the receipt
   * when there is none, so earlier receipts read and verify as before.
   */
  readonly bill?: ReceiptBillFacts | null;
  readonly payee: ReceiptPayeeFacts | null;
  readonly decisions: readonly {
    readonly outcome: string;
    readonly checks: readonly string[];
    readonly decidedBy: string;
    readonly decidedAt: string;
    readonly reason: string | null;
  }[];
  readonly fx: {
    readonly quoteId: string;
    readonly rateMicro: bigint;
    readonly sellMinor: bigint;
    readonly buyMinor: bigint;
    readonly lockedAt: string | null;
  } | null;
  readonly attempts: readonly {
    readonly attemptNo: number;
    readonly provider: string;
    readonly providerRef: string | null;
    readonly status: string;
  }[];
  /** Never the full card number: there is none to give. */
  readonly cards: readonly {
    readonly issuer: string;
    readonly last4: string;
    readonly limitMinor: bigint;
    readonly status: string;
  }[];
  readonly settlements: readonly {
    readonly kind: string;
    readonly amountMinor: bigint;
    readonly currency: string;
    readonly at: string;
  }[];
  readonly ledgerTransactions: readonly string[];
  readonly status: IntentStatus;
}

/** Everything but the last 4 characters becomes "*". */
export function maskTail(value: string): string {
  const keep = value.length > 4 ? value.slice(-4) : "";
  return `${"*".repeat(value.length - keep.length)}${keep}`;
}

const dec = (n: bigint | number): string => n.toString();

/** The facts as canonical data: every number a decimal string. */
export function factsValue(f: ReceiptFacts): CanonicalValue {
  return {
    intent: {
      id: f.intent.id,
      agent_id: f.intent.agentId,
      mandate_id: f.intent.mandateId,
      mandate_version: dec(f.intent.mandateVersion),
      rail: f.intent.rail,
      origin: f.intent.origin,
      amount_minor: dec(f.intent.amountMinor),
      currency: f.intent.currency,
      merchant: f.intent.merchant,
      task: f.intent.task,
      reason: f.intent.reason,
      submitted_at: f.intent.submittedAt,
      ...(f.intent.ownerPass === undefined || f.intent.ownerPass === null
        ? {}
        : { owner_pass: { limits: [...f.intent.ownerPass.limits], by: f.intent.ownerPass.by } }),
    },
    ...(f.bill === undefined || f.bill === null
      ? {}
      : {
          bill: {
            id: f.bill.id,
            branch: f.bill.branch,
            invoice_number: f.bill.invoiceNumber,
            due_on: f.bill.dueOn,
            recorded_by: f.bill.recordedBy,
            weekly_allowance_minor: dec(f.bill.weeklyAllowanceMinor),
            week_used_minor: dec(f.bill.weekUsedMinor),
          },
        }),
    payee:
      f.payee === null
        ? null
        : {
            id: f.payee.id,
            kind: f.payee.kind,
            label: f.payee.label,
            account_last4: f.payee.accountLast4,
            biller_id: f.payee.billerId,
            customer_ref: f.payee.customerRef === null ? null : maskTail(f.payee.customerRef),
          },
    decisions: f.decisions.map((d) => ({
      outcome: d.outcome,
      checks: [...d.checks],
      decided_by: d.decidedBy,
      decided_at: d.decidedAt,
      reason: d.reason,
    })),
    fx:
      f.fx === null
        ? null
        : {
            quote_id: f.fx.quoteId,
            rate_micro: dec(f.fx.rateMicro),
            sell_minor: dec(f.fx.sellMinor),
            buy_minor: dec(f.fx.buyMinor),
            locked_at: f.fx.lockedAt,
          },
    attempts: f.attempts.map((a) => ({
      attempt_no: dec(a.attemptNo),
      provider: a.provider,
      provider_ref: a.providerRef,
      status: a.status,
    })),
    cards: f.cards.map((c) => ({
      issuer: c.issuer,
      last4: c.last4,
      limit_minor: dec(c.limitMinor),
      status: c.status,
    })),
    settlements: f.settlements.map((x) => ({
      kind: x.kind,
      amount_minor: dec(x.amountMinor),
      currency: x.currency,
      at: x.at,
    })),
    ledger_transactions: [...f.ledgerTransactions],
    status: f.status,
  };
}

// --- When an entry is due ------------------------------------------------------

/** An entry already sealed for this intent, as the planner needs it. */
export interface PriorEntry {
  readonly seq: bigint;
  readonly kind: ReceiptKind;
  readonly canonical: string;
}

export type EntryPlan =
  | { readonly kind: "none" }
  | { readonly kind: "receipt" }
  | { readonly kind: "addendum"; readonly receiptSeq: bigint; readonly changes: readonly string[] };

const factsOf = (canonical: string): CanonicalValue => {
  const body = parseCanonical(canonical);
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  return (body as { readonly [k: string]: CanonicalValue })["facts"] ?? null;
};

const field = (v: CanonicalValue, key: string): CanonicalValue =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? ((v as { readonly [k: string]: CanonicalValue })[key] ?? null)
    : null;

function kindCounts(settlements: CanonicalValue): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(settlements)) return out;
  for (const s of settlements as readonly CanonicalValue[]) {
    const k = field(s, "kind");
    if (typeof k === "string") out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/**
 * What to seal now for an intent, given what is already sealed for it
 * (ADR 0011, 2.5). Safe to ask twice: the same facts plan nothing.
 */
export function planEntry(facts: ReceiptFacts, prior: readonly PriorEntry[]): EntryPlan {
  const receipt = prior.find((p) => p.kind === "receipt");
  if (receipt === undefined) {
    return isReceiptStatus(facts.status) ? { kind: "receipt" } : { kind: "none" };
  }
  const last = prior.reduce((a, b) => (b.seq > a.seq ? b : a));
  const before = factsOf(last.canonical);
  const now = factsValue(facts);
  if (canonicalJson(before) === canonicalJson(now)) return { kind: "none" };
  const changes: string[] = [];
  if (field(before, "status") !== field(now, "status")) changes.push(`status:${facts.status}`);
  const was = kindCounts(field(before, "settlements"));
  for (const [k, n] of kindCounts(field(now, "settlements"))) {
    if (n > (was.get(k) ?? 0)) changes.push(`settlement:${k}`);
  }
  if (changes.length === 0) changes.push("updated");
  return { kind: "addendum", receiptSeq: receipt.seq, changes };
}

// --- The entry and its seal ----------------------------------------------------

export interface EntryHeader {
  readonly workspaceId: string;
  readonly seq: bigint;
  readonly kind: ReceiptKind;
  readonly intentId: string;
  /** Addenda only: the receipt this entry belongs to. */
  readonly receiptSeq: bigint | null;
  /** ISO 8601. */
  readonly sealedAt: string;
  /** Addenda only: what happened since the last entry. */
  readonly changes: readonly string[];
}

/** The canonical text of an entry. */
export function entryCanonical(header: EntryHeader, facts: ReceiptFacts): string {
  const body: Record<string, CanonicalValue> = {
    schema: RECEIPT_SCHEMA,
    kind: header.kind,
    workspace_id: header.workspaceId,
    seq: dec(header.seq),
    intent_id: header.intentId,
    sealed_at: header.sealedAt,
    facts: factsValue(facts),
  };
  if (header.kind === "addendum") {
    body["receipt_seq"] = header.receiptSeq === null ? null : dec(header.receiptSeq);
    body["changes"] = [...header.changes];
  }
  return canonicalJson(body);
}

/**
 * The exact text the hash covers (ADR 0011, 2.3). The database recomputes
 * the same thing in its link trigger, as UTF-8.
 */
export function receiptHashInput(e: {
  readonly workspaceId: string;
  readonly seq: bigint;
  readonly prevHash: string | null;
  readonly canonical: string;
}): string {
  return `${RECEIPT_HASH_PREFIX}${e.workspaceId}\n${dec(e.seq)}\n${e.prevHash ?? ""}\n${e.canonical}`;
}

/** One sealed row, exactly as stored. */
export interface SealedEntry {
  readonly workspaceId: string;
  readonly seq: bigint;
  readonly kind: ReceiptKind;
  readonly intentId: string;
  readonly receiptSeq: bigint | null;
  readonly canonical: string;
  readonly hash: string;
  readonly prevHash: string | null;
  /** Ed25519 over the 64 ASCII characters of `hash`, base64. */
  readonly signature: string;
  readonly keyId: string;
}

// --- The verifier --------------------------------------------------------------

export type ChainFailureCode =
  | "wrong_workspace"
  | "seq_gap"
  | "link_broken"
  | "hash_mismatch"
  | "unknown_key"
  | "bad_signature"
  | "body_mismatch"
  | "duplicate_receipt"
  | "orphan_addendum"
  | "missing_receipt"
  | "stale_receipt";

export type ChainResult =
  | { readonly ok: true; readonly entries: number; readonly head: string | null }
  | {
      readonly ok: false;
      readonly code: ChainFailureCode;
      /** The first entry that fails; null for a missing receipt. */
      readonly seq: bigint | null;
      readonly intentId: string | null;
      readonly detail: string;
    };

export interface ChainCrypto {
  /** SHA-256 of the UTF-8 bytes of `text`, lowercase hex. */
  sha256Hex(text: string): string;
  /** Check a signature with the public key `keyId` names. */
  verifySignature(keyId: string, message: string, signature: string): "ok" | "bad" | "unknown_key";
}

const fail = (
  code: ChainFailureCode,
  seq: bigint | null,
  intentId: string | null,
  detail: string,
): ChainResult => ({ ok: false, code, seq, intentId, detail });

function bodyProblem(e: SealedEntry): string | null {
  let body: CanonicalValue;
  try {
    body = parseCanonical(e.canonical);
  } catch (error) {
    return error instanceof Error ? error.message : "unreadable";
  }
  const want: Record<string, CanonicalValue> = {
    schema: RECEIPT_SCHEMA,
    kind: e.kind,
    workspace_id: e.workspaceId,
    seq: dec(e.seq),
    intent_id: e.intentId,
  };
  if (e.kind === "addendum") want["receipt_seq"] = e.receiptSeq === null ? null : dec(e.receiptSeq);
  else if (e.receiptSeq !== null) return "a receipt names a receipt_seq";
  for (const [k, v] of Object.entries(want)) {
    if (field(body, k) !== v) return `${k} does not match the row`;
  }
  return null;
}

/** What is wrong with one entry on its own: its hash, signature and body. */
function entryProblem(
  e: SealedEntry,
  crypto: ChainCrypto,
): readonly [ChainFailureCode, string] | null {
  if (crypto.sha256Hex(receiptHashInput(e)) !== e.hash) {
    return ["hash_mismatch", "hash does not match the entry"];
  }
  const sig = crypto.verifySignature(e.keyId, e.hash, e.signature);
  if (sig === "unknown_key") return ["unknown_key", `no public key ${e.keyId}`];
  if (sig === "bad") return ["bad_signature", "signature does not match the hash"];
  const problem = bodyProblem(e);
  return problem === null ? null : ["body_mismatch", problem];
}

/**
 * Check one intent's entries (GET /v1/receipts/{intentId}/verify, ADR 0018
 * 4.5): each entry's hash, signature and body, and that its addenda follow
 * its one receipt. It cannot see the links to other intents' entries, so a
 * break between them is found only by the whole-chain check (verifyChain).
 * `entries` in chain order; none is a failure (nothing sealed to check).
 */
export function verifyIntentEntries(
  workspaceId: string,
  intentId: string,
  entries: readonly SealedEntry[],
  crypto: ChainCrypto,
): ChainResult {
  let receiptSeq: bigint | null = null;
  let lastSeq = 0n;
  for (const e of entries) {
    const at = (code: ChainFailureCode, detail: string) => fail(code, e.seq, e.intentId, detail);
    if (e.workspaceId !== workspaceId) return at("wrong_workspace", "entry from another workspace");
    if (e.intentId !== intentId) return at("body_mismatch", "entry for another intent");
    if (e.seq <= lastSeq) return at("seq_gap", "entries are out of order");
    lastSeq = e.seq;
    const own = entryProblem(e, crypto);
    if (own !== null) return at(own[0], own[1]);
    if (e.kind === "receipt") {
      if (receiptSeq !== null) return at("duplicate_receipt", "a second receipt");
      receiptSeq = e.seq;
    } else if (e.receiptSeq === null || e.receiptSeq !== receiptSeq) {
      return at("orphan_addendum", "addendum without its earlier receipt");
    }
  }
  if (receiptSeq === null) return fail("missing_receipt", null, intentId, "nothing is sealed yet");
  const last = entries.at(-1);
  return { ok: true, entries: entries.length, head: last === undefined ? null : last.hash };
}

/**
 * Check a workspace's whole chain from the rows alone (ADR 0011, 2.7).
 * `entries` in stored order. `current` holds the facts of every intent
 * that is not waiting for a seal job: each one's latest entry must say
 * exactly that, so a deleted receipt or addendum, even the last one, is
 * found. Stops at the first problem.
 */
export function verifyChain(
  workspaceId: string,
  entries: readonly SealedEntry[],
  crypto: ChainCrypto,
  current: ReadonlyMap<string, ReceiptFacts> = new Map(),
): ChainResult {
  const receipts = new Map<string, bigint>(); // intent -> receipt seq
  let prev: SealedEntry | null = null;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as SealedEntry;
    const at = (code: ChainFailureCode, detail: string) => fail(code, e.seq, e.intentId, detail);
    if (e.workspaceId !== workspaceId) return at("wrong_workspace", "entry from another workspace");
    if (e.seq !== BigInt(i + 1)) return at("seq_gap", `expected seq ${i + 1}`);
    if (e.prevHash !== (prev === null ? null : prev.hash)) {
      return at("link_broken", "prev_hash is not the previous entry's hash");
    }
    const own = entryProblem(e, crypto);
    if (own !== null) return at(own[0], own[1]);
    if (e.kind === "receipt") {
      if (receipts.has(e.intentId)) return at("duplicate_receipt", "a second receipt");
      receipts.set(e.intentId, e.seq);
    } else if (e.receiptSeq === null || receipts.get(e.intentId) !== e.receiptSeq) {
      return at("orphan_addendum", "addendum without its earlier receipt");
    }
    prev = e;
  }
  // Each intent's entries, grouped once: a filter per intent made this
  // check grow with intents x entries (Optimizer, Unit 10).
  const byIntent = new Map<string, PriorEntry[]>();
  for (const e of entries) {
    const prior = { seq: e.seq, kind: e.kind, canonical: e.canonical };
    const list = byIntent.get(e.intentId);
    if (list === undefined) byIntent.set(e.intentId, [prior]);
    else list.push(prior);
  }
  for (const [intentId, facts] of current) {
    const plan = planEntry(facts, byIntent.get(intentId) ?? []);
    if (plan.kind === "receipt") {
      return fail("missing_receipt", null, intentId, "a finished intent has no receipt");
    }
    if (plan.kind === "addendum") {
      return fail("stale_receipt", null, intentId, "the latest entry does not match the intent");
    }
  }
  return { ok: true, entries: entries.length, head: prev === null ? null : prev.hash };
}
