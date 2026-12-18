/**
 * The chaos test (ADR 0009, 2.11). Each run approves one card payment and
 * one transfer, then lets two workers execute them while the rails fail at
 * random, the worker crashes before and after commits, and a second worker
 * sometimes runs the same job at once. Time is virtual: the runner jumps
 * to the next due job instead of waiting.
 *
 * At the end of every run it compares what the database says with what the
 * mock providers really did. The one thing that must never happen: two live
 * cards, or two transfers, for one payment.
 */
import {
  MOCK_PAYOUT_FEE_MINOR,
  randomFaults,
  seededRandom,
  type SignedDelivery,
} from "@ase/adapters";
import { PAYOUT_FEE_RESERVE_MINOR, nairaForCents, refundNaira, type CardQuote } from "@ase/domain";
import {
  executeIntent,
  confirmPayout,
  receiveWebhook,
  runWorker,
  verifyReceiptChain,
  type ExecTransaction,
  type ExecutionDeps,
  type ExecutionStore,
  type RailHealthStore,
  type ReceiptStore,
  type Timer,
} from "@ase/application";
import { instant, type Instant, type IntentId, type WorkspaceId } from "@ase/domain";
import { mockRails, receiptKeyring, sha256Hex, type MockRails } from "./wiring";

/** One receipt key for every chaos run in this process. */
export const CHAOS_KEYS = receiptKeyring({});

/** What one run's world looks like at the end, read straight from the store. */
export interface Observed {
  readonly cardStatus: string;
  readonly transferStatus: string;
  /** Cards the store holds for the card payment that are not closed (active or frozen). */
  readonly storedLiveCards: number;
  readonly storedCardRefs: readonly string[];
  /** The card payment's attempts: our idempotency key and what we believe happened. */
  readonly cardAttempts: readonly { readonly key: string; readonly status: string }[];
  /** Attempts marked succeeded, per payment. */
  readonly cardSucceeded: number;
  readonly transferSucceeded: number;
  /** Ledger totals per currency across the workspace: must be zero. */
  readonly ledgerNgn: bigint;
  readonly ledgerUsd: bigint;
  readonly wallet: bigint;
  readonly hold: bigint;
  readonly pendingJobs: number;
  readonly deadJobs: number;
  /** Settlement rows per kind, across the workspace (ADR 0010, 2.4). */
  readonly settlements: Readonly<Record<string, number>>;
  /** Webhook rows stored for this workspace's payments. */
  readonly webhooksStored: number;
}

export interface Run {
  readonly workspaceId: WorkspaceId;
  readonly cardIntentId: IntentId;
  readonly transferIntentId: IntentId;
  readonly topUp: bigint;
  /** Naira the card payment costs (its locked quote). */
  readonly cardNaira: bigint;
  readonly cardQuote: CardQuote;
  readonly transferNaira: bigint;
}

/** A place to run: the memory store or Postgres. */
export interface ChaosWorld {
  readonly store: ExecutionStore;
  readonly health: RailHealthStore;
  /** The receipt chain over the same database (ADR 0011). */
  readonly receipts: ReceiptStore;
  /** Approve a fresh card payment and transfer in a fresh workspace, at `now`. */
  newRun(now: Instant): Promise<Run>;
  /** When the next pending job in this run's workspace is due; null if none. */
  nextDue(run: Run): Promise<Instant | null>;
  observe(run: Run): Promise<Observed>;
}

export interface ChaosOptions {
  readonly seed: number;
  /** Chance each provider call misbehaves. */
  readonly faultRate?: number;
  /** Chance a transaction crashes, before or after its commit. */
  readonly crashRate?: number;
  /** Chance a second worker runs the same payment at the same time. */
  readonly doubleRunRate?: number;
  /** Real-time timer for the issuer's 2 s wait for Àṣẹ's answer. */
  readonly authoriseTimer?: Timer;
  /**
   * Where virtual time starts. Breakers and provider statistics are global,
   * so runs sharing a world must never move time backwards.
   */
  readonly startAt?: number;
  /** Wraps the store, to break a rule on purpose (the deliberate-break check). */
  readonly breakStore?: (store: ExecutionStore) => ExecutionStore;
  /**
   * The replay proof (ADR 0010, 2.9): the merchant charges, captures and
   * sometimes refunds; a bank sometimes returns a settled transfer; and
   * every signed webhook is delivered 1 to 5 times, shuffled, sometimes
   * several copies at once.
   */
  readonly replay?: boolean;
}

export interface RunResult {
  readonly seed: number;
  /** The workspace and payments this run made. */
  readonly run: Run;
  /** Virtual time when the run ended. */
  readonly endedAt: number;
  readonly observed: Observed;
  /** Open cards at the issuers for the payment that we know about: must be at most one. */
  readonly issuerLiveCards: number;
  /**
   * Cards we never learned about: every lookup went unanswered. They must
   * have expired at the issuer by the end, and never been able to spend.
   */
  readonly leftToExpire: number;
  /** Transfers that really moved money for the transfer payment. */
  readonly transfersMoved: number;
  /** Charges approved on a card the store does not hold as the payment's card. */
  readonly strayCardChargesApproved: number;
  /** Replay only: webhook copies delivered, and the distinct events among them. */
  readonly deliveries: number;
  readonly events: number;
  /** Entries sealed in this run's chain, and whether it verified. */
  readonly receiptEntries: number;
  readonly chainVerified: boolean;
  readonly problems: readonly string[];
}

export class ChaosCrash extends Error {}

/**
 * Provider deadlines fire on the next turn of the event loop: a mock that
 * answers always beats them, and one that hangs always loses, without
 * waiting in real time. Short waits (health checks) never fire.
 */
export const fastTimer: Timer = {
  after(ms) {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      if (ms >= 2_000) handle = setTimeout(resolve, 0);
    });
    return { elapsed, cancel: () => clearTimeout(handle) };
  },
};

/** Crash the worker at random: inside a transaction (rolled back) or right after its commit. */
function crashingStore(store: ExecutionStore, random: () => number, rate: number): ExecutionStore {
  return {
    ...store,
    async inWorkspace<T>(ws: WorkspaceId, fn: (tx: ExecTransaction) => Promise<T>) {
      const result = await store.inWorkspace(ws, async (tx) => {
        const r = await fn(tx);
        if (random() < rate / 2) throw new ChaosCrash("crashed before commit");
        return r;
      });
      if (random() < rate / 2) throw new ChaosCrash("crashed after commit");
      return result;
    },
  };
}

const MAX_STEPS = 400;

/** One seeded run, start to finish. */
export async function chaosRun(world: ChaosWorld, options: ChaosOptions): Promise<RunResult> {
  const random = seededRandom(options.seed);
  let t = Math.max(Date.now(), options.startAt ?? 0);
  const clock = { now: (): Instant => instant(t) };
  const faults = randomFaults(random, options.faultRate ?? 0.3);
  const base = options.breakStore ? options.breakStore(world.store) : world.store;
  const store = crashingStore(base, random, options.crashRate ?? 0.05);
  const rails: MockRails = mockRails({
    timer: fastTimer,
    clock,
    store: world.store,
    faults,
    refPrefix: `run${options.seed}`,
    ...(options.authoriseTimer === undefined ? {} : { authoriseTimer: options.authoriseTimer }),
  });
  const deps: ExecutionDeps = {
    store,
    health: world.health,
    rails,
    clock,
    timer: fastTimer,
    seal: { receipts: world.receipts, signer: CHAOS_KEYS.signer, clock, sha256Hex },
  };

  const run = await world.newRun(clock.now());
  const problems: string[] = [];
  const issuers = rails.issuers;
  const transfers = rails.transfers;

  /**
   * Try to spend every open card the store does not hold as the payment's
   * card. Àṣẹ must decline all of them, whether or not it knows they exist.
   */
  let strayCardChargesApproved = 0;
  async function probeUnknownCards(): Promise<number> {
    const held = (await world.observe(run)).storedCardRefs;
    let approved = 0;
    for (const issuer of issuers) {
      for (const [key, card] of issuer.cards) {
        if (card.metadata.intentId !== run.cardIntentId || card.status !== "active") continue;
        if (held.includes(card.cardRef)) continue;
        const answer = await issuer.charge(card.cardRef, {
          merchant: card.merchant,
          amountMinor: card.limitMinor,
          currency: "USD",
        });
        if (answer.outcome !== "approve") continue;
        // A second worker may have adopted this very card while we asked: then it was the payment's card.
        const after = await world.observe(run);
        const adopted = after.cardAttempts.some((a) => a.key === key && a.status === "succeeded");
        if (!adopted) approved += 1;
      }
    }
    return approved;
  }

  // --- The replay proof: the outside world acts, and its webhooks arrive many times.
  const replay = options.replay === true;
  const merchantCharges = replay && random() < 0.7;
  const merchantRefunds = replay && random() < 0.4;
  const bankReverses = replay && random() < 0.3;
  let captured = 0n;
  let refunded = 0n;
  let merchantDone = !merchantCharges;
  let reversed = false;
  const delivered = new Map<SignedDelivery, number>();
  const pool: {
    readonly d: SignedDelivery;
    readonly provider: string;
    readonly rail: string;
    left: number;
  }[] = [];
  const intakeDeps = { rails, store, clock, sha256Hex };
  let deliveries = 0;

  /** Gather every webhook the providers sent since we last looked. */
  function collect(): void {
    if (!replay) return;
    const sources = [
      ...issuers.map((i) => ({ id: i.id, rail: "card", list: i.deliveries })),
      ...transfers.map((p) => ({ id: p.id, rail: "transfer", list: p.deliveries })),
    ];
    for (const src of sources) {
      for (const d of src.list) {
        if (delivered.has(d)) continue;
        delivered.set(d, 0);
        pool.push({ d, provider: src.id, rail: src.rail, left: 1 + Math.floor(random() * 5) });
      }
    }
  }

  /** Deliver a random handful of copies, in random order, some at once. */
  async function deliverSome(all: boolean): Promise<void> {
    const order = pool.filter((p) => p.left > 0).sort(() => random() - 0.5);
    const batch = all ? order : order.slice(0, Math.ceil(order.length * random()));
    const sends: Promise<unknown>[] = [];
    for (const p of batch) {
      const copies = random() < 0.3 ? Math.min(p.left, 2) : 1;
      for (let c = 0; c < copies; c++) {
        p.left -= 1;
        deliveries += 1;
        delivered.set(p.d, (delivered.get(p.d) ?? 0) + 1);
        sends.push(
          receiveWebhook(intakeDeps, p.rail, p.provider, p.d.rawBody, p.d.headers).catch(
            () => undefined,
          ),
        );
      }
    }
    await Promise.all(sends);
    await store.matchWebhooks(clock.now()).catch(() => undefined);
  }

  /** The merchant charges the payment's card once it is ours, captures, and may refund. */
  async function merchantActs(): Promise<void> {
    if (merchantDone) return;
    const held = (await world.observe(run)).storedCardRefs;
    for (const issuer of issuers) {
      for (const card of issuer.cards.values()) {
        if (card.metadata.intentId !== run.cardIntentId || !held.includes(card.cardRef)) continue;
        if (card.status !== "active") continue;
        merchantDone = true;
        const cents =
          random() < 0.5
            ? card.limitMinor
            : 1n + BigInt(Math.floor(random() * Number(card.limitMinor)));
        const answer = await issuer.charge(card.cardRef, {
          merchant: card.merchant,
          amountMinor: cents,
          currency: "USD",
        });
        if (answer.outcome !== "approve") return;
        issuer.capture(card.cardRef, cents);
        captured = cents;
        if (merchantRefunds) {
          const back = 1n + BigInt(Math.floor(random() * Number(cents)));
          issuer.refund(card.cardRef, back);
          refunded = back;
        }
        return;
      }
    }
  }

  /** Now and then a bank returns a transfer after it settled. */
  async function bankActs(): Promise<void> {
    if (!bankReverses || reversed) return;
    if ((await world.observe(run)).transferStatus !== "settled") return;
    for (const p of transfers) {
      const m = p.moved.find((x) => x.reference.startsWith(`${run.transferIntentId}:`));
      if (m === undefined) continue;
      p.reverse(m.reference);
      reversed = true;
      return;
    }
  }

  // A second worker that picked up the same payment (an expired lease).
  const doubles: Promise<unknown>[] = [];
  if (random() < (options.doubleRunRate ?? 0.3)) {
    doubles.push(executeIntent(deps, run.workspaceId, run.cardIntentId).catch(() => undefined));
  }
  if (random() < (options.doubleRunRate ?? 0.3)) {
    doubles.push(executeIntent(deps, run.workspaceId, run.transferIntentId).catch(() => undefined));
  }

  let steps = 0;
  for (; steps < MAX_STEPS; steps++) {
    // Two workers at once; claiming leases each job to one of them.
    const [a, b] = await Promise.all([
      runWorker(deps, 5).catch(() => []),
      runWorker(deps, 5).catch(() => []),
    ]);
    strayCardChargesApproved += await probeUnknownCards();
    if (replay) {
      await merchantActs();
      await bankActs();
      collect();
      await deliverSome(false);
    }
    if (a.length + b.length > 0) continue;
    if (replay && pool.some((p) => p.left > 0)) {
      await deliverSome(true);
      continue;
    }
    if (random() < (options.doubleRunRate ?? 0.3) / 3) {
      // Now and then, a stray confirm alongside nothing else.
      await confirmPayout(deps, run.workspaceId, run.transferIntentId).catch(() => undefined);
    }
    const due = await world.nextDue(run);
    if (due === null) break;
    t = Math.max(t + 1, due);
  }
  await Promise.all(doubles);
  if (steps >= MAX_STEPS) problems.push("did not finish within the step limit");

  const observed = await world.observe(run);
  const transfersMoved = transfers.reduce((n, p) => n + p.movedFor(run.transferIntentId), 0);

  // Every card still open at an issuer: one we know about, or one we never heard of.
  let issuerLiveCards = 0;
  let leftToExpire = 0;
  for (const issuer of issuers) {
    for (const [key, card] of issuer.cards) {
      if (card.metadata.intentId !== run.cardIntentId || card.status === "closed") continue;
      const attempt = observed.cardAttempts.find((a) => a.key === key);
      const neverHeard =
        attempt?.status === "unknown" && !observed.storedCardRefs.includes(card.cardRef);
      if (!neverHeard) {
        issuerLiveCards += 1;
      } else {
        leftToExpire += 1;
        if (t < card.expiresAt)
          problems.push("a card we never heard of had not expired at the end");
      }
    }
  }

  // The invariants.
  if (issuerLiveCards > 1) problems.push(`${issuerLiveCards} live cards for one payment`);
  if (transfersMoved > 1) problems.push(`${transfersMoved} transfers for one payment`);
  if (observed.storedLiveCards > 1) problems.push("two active cards stored");
  if (observed.cardSucceeded > 1 || observed.transferSucceeded > 1) {
    problems.push("two successful attempts for one payment");
  }
  if (observed.ledgerNgn !== 0n || observed.ledgerUsd !== 0n) problems.push("ledger unbalanced");
  if (strayCardChargesApproved > 0) problems.push("a stray card was allowed to spend");
  if (observed.pendingJobs > 0 && steps < MAX_STEPS) problems.push("jobs left pending");

  // Each final state must match what the providers did and what the ledger holds.
  let spent = 0n;
  let held = 0n;
  switch (observed.cardStatus) {
    case "settled":
      // Captured once at the locked rate; any refund came back once, rounded down.
      spent += nairaForCents(run.cardQuote, captured) - refundNaira(run.cardQuote, refunded);
      if (captured === 0n) problems.push("settled, but the merchant captured nothing");
      break;
    case "voided":
      // Never charged: past its expiry the card is voided and the whole naira comes back.
      if (issuerLiveCards !== 0) problems.push("voided, but a card is still open at the issuer");
      if (captured > 0n) problems.push("voided, but the merchant captured");
      break;
    case "needs_attention":
      // A charge was approved and never captured: after 7 days a person
      // decides, and the naira stays with the issuer until then.
      spent += run.cardNaira;
      break;
    case "failed":
      if (observed.storedLiveCards !== 0) problems.push("failed card payment with a live card");
      break;
    default:
      problems.push(`card payment ended ${observed.cardStatus}`);
  }
  switch (observed.transferStatus) {
    case "settled":
      // The provider's fee came out of the reserve; the rest of it came back.
      spent += run.transferNaira + MOCK_PAYOUT_FEE_MINOR;
      if (reversed) problems.push("the bank returned it, but it is still settled");
      if (transfersMoved !== 1) problems.push(`settled, but ${transfersMoved} transfers moved`);
      break;
    case "failed":
      if (transfersMoved !== 0) problems.push("failed, but the money moved");
      break;
    case "needs_attention":
      if ((observed.settlements["payout_reversed"] ?? 0) > 0) {
        // It settled, then the bank returned it: the amount is back, the fee stays spent.
        spent += MOCK_PAYOUT_FEE_MINOR;
        if (!reversed) problems.push("a reversal was posted that the bank never made");
      } else {
        // A person decides; the money and its fee reserve stay held, whether or not it moved.
        held += run.transferNaira + PAYOUT_FEE_RESERVE_MINOR;
      }
      break;
    default:
      problems.push(`transfer ended ${observed.transferStatus}`);
  }
  if (observed.hold !== held) problems.push(`hold is ${observed.hold}, expected ${held}`);
  // Each effect on money happened at most once, whatever was replayed.
  for (const [kind, n] of Object.entries(observed.settlements)) {
    if (n > 1) problems.push(`${n} ${kind} settlements`);
  }
  if (replay && observed.webhooksStored > delivered.size) {
    problems.push(`${observed.webhooksStored} webhooks stored for ${delivered.size} events`);
  }
  if (observed.wallet !== run.topUp - spent - held) {
    problems.push(`wallet is ${observed.wallet}, expected ${run.topUp - spent - held}`);
  }

  // Every outcome ends in exactly one receipt, and the chain verifies
  // (ADR 0011, 2.9 step 3), whatever crashed or ran twice on the way.
  const chain = await verifyReceiptChain(
    { receipts: world.receipts, keys: CHAOS_KEYS.keys, sha256Hex },
    run.workspaceId,
  );
  if (!chain.ok) problems.push(`receipt chain: ${chain.code} at ${String(chain.seq)}`);
  const sealed = (await world.receipts.snapshot(run.workspaceId)).entries;
  for (const [intentId, status] of [
    [run.cardIntentId, observed.cardStatus],
    [run.transferIntentId, observed.transferStatus],
  ] as const) {
    const receipts = sealed.filter((e) => e.intentId === intentId && e.kind === "receipt").length;
    // needs_attention is a question, not an outcome: it has a receipt only
    // if the payment reached one before (ADR 0011, 2.5).
    const ok = status === "needs_attention" ? receipts <= 1 : receipts === 1;
    if (!ok) problems.push(`${receipts} receipts for ${intentId}, which is ${status}`);
  }

  return {
    seed: options.seed,
    run,
    endedAt: t,
    observed,
    issuerLiveCards,
    leftToExpire,
    transfersMoved,
    strayCardChargesApproved,
    deliveries,
    events: delivered.size,
    receiptEntries: sealed.length,
    chainVerified: chain.ok,
    problems,
  };
}

export interface ChaosSummary {
  readonly runs: number;
  readonly duplicateLiveCards: number;
  readonly duplicateTransfers: number;
  /** Runs where a card we never heard of was left to expire (it could never spend). */
  readonly cardsLeftToExpire: number;
  readonly strayCardChargesApproved: number;
  /** Replay only: webhook copies delivered, and distinct events among them. */
  readonly deliveries: number;
  readonly events: number;
  /** Runs where some effect on money was recorded more than once. */
  readonly doubleEffects: number;
  /** Receipt entries sealed across all runs, and runs whose chain failed to verify. */
  readonly receiptEntries: number;
  readonly brokenChains: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly failures: readonly RunResult[];
}

export async function chaos(
  world: () => ChaosWorld | Promise<ChaosWorld>,
  runs: number,
  options: Omit<ChaosOptions, "seed"> & { readonly firstSeed?: number },
): Promise<ChaosSummary> {
  const outcomes: Record<string, number> = {};
  const failures: RunResult[] = [];
  let duplicateLiveCards = 0;
  let duplicateTransfers = 0;
  let cardsLeftToExpire = 0;
  let strayCardChargesApproved = 0;
  let deliveries = 0;
  let events = 0;
  let doubleEffects = 0;
  let receiptEntries = 0;
  let brokenChains = 0;
  let startAt = options.startAt ?? 0;
  for (let i = 0; i < runs; i++) {
    const r = await chaosRun(await world(), {
      ...options,
      seed: (options.firstSeed ?? 1) + i,
      startAt,
    });
    startAt = r.endedAt + 1;
    const key = `card ${r.observed.cardStatus}, transfer ${r.observed.transferStatus}`;
    outcomes[key] = (outcomes[key] ?? 0) + 1;
    if (r.issuerLiveCards > 1) duplicateLiveCards += 1;
    if (r.transfersMoved > 1) duplicateTransfers += 1;
    if (r.leftToExpire > 0) cardsLeftToExpire += 1;
    strayCardChargesApproved += r.strayCardChargesApproved;
    deliveries += r.deliveries;
    events += r.events;
    if (Object.values(r.observed.settlements).some((n) => n > 1)) doubleEffects += 1;
    receiptEntries += r.receiptEntries;
    if (!r.chainVerified) brokenChains += 1;
    if (r.problems.length > 0) failures.push(r);
  }
  return {
    runs,
    duplicateLiveCards,
    duplicateTransfers,
    cardsLeftToExpire,
    strayCardChargesApproved,
    deliveries,
    events,
    doubleEffects,
    receiptEntries,
    brokenChains,
    outcomes,
    failures,
  };
}
