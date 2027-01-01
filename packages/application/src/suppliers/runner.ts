/**
 * The supplier agent (ADR 0021, unit 65). Called from the worker tick.
 *
 * It is ordinary code on a schedule. It can only turn a bill a person recorded
 * into a payment request, and the request goes through the same engine as any
 * other: `submitSpendIntent`, with what an owner authorised stated beside it.
 * There is no second way for money to move.
 *
 * One pass over a business takes one step at a time, each decided from a fresh
 * read under the runner's lease: make a regular's bill, or tell someone, or
 * put one bill to the engine. The engine's hard rules are run first with
 * nothing written, so a bill a limit stops is left unpaid and the owner hears
 * which limit, instead of a failed payment on the record.
 *
 * Nothing here decides whether a bill already has a payment. Migration 0053
 * does, in the same step that writes the payment: a second one for the same
 * bill is refused, whatever this code believes. The key names the bill and the
 * try, so a crash after the payment was written finds that payment again.
 */
import {
  HELD_REMIND_MS,
  PENDING_RECHECK_MS,
  PayeeId,
  billKey,
  billStep,
  instant,
  lagosDay,
  limitsStopping,
  regularStep,
  tellNow,
  type AgentId,
  type BillWait,
  type Instant,
  type LocalDay,
  type PassableLimit,
  type PlannedBill,
  type WorkspaceId,
} from "@ase/domain";
import { STUCK_EVALUATION_MS } from "../intents/decide";
import type { SubmitCommand, submitSpendIntent } from "../intents/submit-spend-intent";
import type { Clock, KeyHasher } from "../ports";
import type { CheckSeen } from "../repeating/runner";
import { askAboveOf, plansFor } from "./plan";
import type {
  BillRecord,
  ClaimedWorkspace,
  RegularRecord,
  SupplierRecord,
  SupplierRunnerStore,
  SupplierRunnerTransaction,
} from "./ports";
import {
  REASON_WORDS,
  figureNotice,
  missedNotice,
  taskWords,
  waitNotice,
  type Notice,
} from "./words";

/** Businesses looked at side by side. A tick claims more while it has time left. */
export const SUPPLIER_BATCH = 10;
/** The lease on a claimed business; a crashed tick lets go after this. */
export const SUPPLIER_LEASE_MS = 60_000;
/** A tick stops starting new steps after this long: other work shares it. */
export const SUPPLIER_TICK_MS = 8_000;
/** Steps in one pass over one business. */
export const SUPPLIER_MAX_STEPS = 100;
/** After an error, look at that bill or business again after this long. */
export const SUPPLIER_ERROR_BACKOFF_MS = 15 * 60_000;
/** Too many requests this hour, or this day in a sandbox: nobody has to act. */
const BUSY_RETRY_MS = 15 * 60_000;

export interface SupplierRunnerDeps {
  readonly store: SupplierRunnerStore;
  readonly clock: Clock;
  readonly submit: ReturnType<typeof submitSpendIntent>;
  readonly hasher: KeyHasher;
  /** The engine's hard rules for a payment made now, with nothing written. */
  readonly preview: (command: SubmitCommand, at: Instant) => Promise<readonly CheckSeen[]>;
  /** Told about a business the runner could not finish, for the log. */
  readonly onError?: (
    where: { readonly workspaceId: string; readonly billId: string | null },
    error: unknown,
  ) => void;
}

export interface SupplierRunnerReport {
  readonly looked: number;
  /** Bills put to the engine. */
  readonly submitted: number;
  /** Notices about bills that wait. */
  readonly told: number;
  /** Bills made from regulars. */
  readonly made: number;
  readonly errors: number;
}

type Tally = { -readonly [K in keyof SupplierRunnerReport]: SupplierRunnerReport[K] };

type Step =
  | { readonly kind: "release"; readonly next: Instant | null }
  /** Something was written: read again. */
  | { readonly kind: "again" }
  | {
      readonly kind: "submit";
      readonly billId: string;
      readonly command: SubmitCommand;
      /** Finishing a payment already made, whose check never came back. */
      readonly finish: boolean;
    };

export function runSuppliers(deps: SupplierRunnerDeps) {
  return async (): Promise<SupplierRunnerReport> => {
    const started = deps.clock.now();
    const tally: Tally = { looked: 0, submitted: 0, told: 0, made: 0, errors: 0 };
    const look = async (c: ClaimedWorkspace): Promise<void> => {
      try {
        await runBusiness(deps, c, started, tally);
      } catch (error) {
        tally.errors += 1;
        deps.onError?.({ workspaceId: c.workspaceId, billId: null }, error);
        try {
          const later = instant(deps.clock.now() + SUPPLIER_ERROR_BACKOFF_MS);
          await deps.store.inWorkspace(c.workspaceId, (tx) => tx.release(later, c.seenNextRunAt));
        } catch {
          // The lease runs out on its own; a later tick tries again.
        }
      }
    };
    // Most bills are paid at 09:00, and most of a bill's time is Claude's
    // check, so businesses are looked at side by side, each one's bills in turn.
    let claimed: readonly ClaimedWorkspace[];
    do {
      claimed = await deps.store.claim(SUPPLIER_BATCH, SUPPLIER_LEASE_MS, started);
      tally.looked += claimed.length;
      await Promise.all(claimed.map(look));
    } while (claimed.length === SUPPLIER_BATCH && deps.clock.now() - started < SUPPLIER_TICK_MS);
    return tally;
  };
}

async function runBusiness(
  deps: SupplierRunnerDeps,
  c: ClaimedWorkspace,
  started: Instant,
  tally: Tally,
): Promise<void> {
  for (let n = 0; n < SUPPLIER_MAX_STEPS; n += 1) {
    if (deps.clock.now() - started >= SUPPLIER_TICK_MS) break;
    const step = await deps.store.inWorkspace(c.workspaceId, async (tx) => {
      const next = await nextStep(deps, tx, c.workspaceId, tally);
      if (next.kind === "release") await tx.release(next.next, c.seenNextRunAt);
      return next;
    });
    if (step.kind === "release") return;
    if (step.kind === "submit") await payBill(deps, c.workspaceId, step, tally);
  }
  // More to do: carry on next tick.
  await deps.store.inWorkspace(c.workspaceId, (tx) =>
    tx.release(deps.clock.now(), c.seenNextRunAt),
  );
}

/** The first thing to do in this business, or when to look again. */
async function nextStep(
  deps: SupplierRunnerDeps,
  tx: SupplierRunnerTransaction,
  ws: WorkspaceId,
  tally: Tally,
): Promise<Step> {
  const now = deps.clock.now();
  const today = lagosDay(now);
  const rules = await tx.payingRules(today);
  if (rules.agent === null) return { kind: "release", next: null };
  let next: Instant | null = null;
  const lookBy = (at: Instant | null) => {
    if (at !== null && (next === null || at < next)) next = at;
  };

  const bills = await tx.openBills();
  for (const bill of bills) {
    const p = bill.payment;
    if (p?.live !== true) continue;
    if (p.status !== "submitted" && p.status !== "evaluating") {
      // A payment that moves wakes the runner (0053); this is the fallback.
      lookBy(instant(now + PENDING_RECHECK_MS));
      continue;
    }
    const stuckAt = instant(p.madeAt + STUCK_EVALUATION_MS + 1);
    // After an error finishing it, it waits its turn like any other bill.
    const from = bill.lookAt !== null && bill.lookAt > stuckAt ? bill.lookAt : stuckAt;
    if (now < from) lookBy(from);
    else {
      return {
        kind: "submit",
        billId: bill.id,
        finish: true,
        command: command(
          deps,
          ws,
          rules.agent.id,
          bill,
          bill.attempts,
          await payeeOf(tx, bill),
          0n,
          null,
        ),
      };
    }
  }
  // An owner's pause stops it (rule 3): it starts nothing and says nothing.
  // Starting it again wakes this.
  if (rules.agent.paused) return { kind: "release", next };

  for (const regular of await tx.regulars()) {
    const at = await regularDue(tx, regular, now, today, tally);
    if (at === "done") return { kind: "again" };
    lookBy(at);
  }

  // A bill recorded for a regular above is read on the next step.
  const askAboveMinor = askAboveOf(rules);
  const suppliers = new Map((await tx.suppliers()).map((s) => [s.id, s]));
  const plans = new Map<string, PlannedBill>();
  for (const s of suppliers.values()) {
    const own = bills.filter((b) => b.supplierId === s.id);
    if (own.length > 0) for (const p of plansFor(s, own, rules, today)) plans.set(p.id, p);
  }
  // Oldest due first (rule 15): the order openBills gives.
  for (const bill of bills) {
    const plan = plans.get(bill.id);
    const supplier = suppliers.get(bill.supplierId);
    if (bill.payment?.live === true || plan === undefined || supplier === undefined) continue;
    const step = billStep({ bill, plan, askAboveMinor, now });
    switch (step.kind) {
      case "wait":
        lookBy(step.at);
        break;
      case "tell":
        await tell(tx, bill, step.code, now, null, [], null);
        tally.told += 1;
        return { kind: "again" };
      case "pay":
        return {
          kind: "submit",
          billId: bill.id,
          finish: false,
          command: command(
            deps,
            ws,
            rules.agent.id,
            bill,
            bill.attempts + 1,
            supplier.payeeId,
            step.upToMinor,
            supplier,
          ),
        };
    }
  }
  return { kind: "release", next };
}

async function payeeOf(tx: SupplierRunnerTransaction, bill: BillRecord): Promise<string> {
  // A payment out keeps the account it was made to, even after a change.
  const made = await tx.paymentPayee(bill.id);
  if (made === null) throw new Error("a payment for a bill has no payee");
  return made;
}

function command(
  deps: SupplierRunnerDeps,
  workspaceId: WorkspaceId,
  agentId: AgentId,
  bill: BillRecord,
  attempt: number,
  payeeId: string,
  upToMinor: bigint,
  supplier: SupplierRecord | null,
): SubmitCommand {
  const idempotencyKey = billKey(bill.id, attempt);
  const confirmedBy = supplier?.terms?.payeeConfirmedBy ?? null;
  return {
    agent: { agentId, workspaceId },
    idempotencyKey,
    requestHash: deps.hasher.sha256Hex(
      JSON.stringify({ key: idempotencyKey, payeeId, amountMinor: bill.amountMinor.toString() }),
    ),
    rail: "transfer",
    amountMinor: bill.amountMinor,
    currency: "NGN",
    merchant: null,
    payeeId,
    task: taskWords(bill),
    reason: REASON_WORDS,
    // Always stated, even as zero: without it a small bill would pass under
    // the agent's own threshold with nobody asked.
    authorised: {
      payTo: { payeeId: PayeeId(payeeId) },
      upToMinor,
      ...(confirmedBy === null ? {} : { payeeConfirmedBy: confirmedBy }),
    },
  };
}

/** Looks with the engine's rules first, then asks for the payment. */
async function payBill(
  deps: SupplierRunnerDeps,
  ws: WorkspaceId,
  step: Extract<Step, { kind: "submit" }>,
  tally: Tally,
): Promise<void> {
  try {
    if (!step.finish) {
      const seen = await deps.preview(step.command, deps.clock.now());
      if (seen.some((c) => c.outcome === "block")) {
        await stoppedByRules(deps, ws, step.billId, seen, tally);
        return;
      }
    }
    const result = await deps.submit(step.command);
    switch (result.kind) {
      case "created":
      case "replayed":
      case "evaluating":
        tally.submitted += 1;
        return;
      case "daily_limit":
        await waitFor(deps, ws, step.billId, "daily_limit", BUSY_RETRY_MS, [], null, tally);
        return;
      case "key_reused":
      case "key_limit":
        // The key is the agent's own and it has no key limits: a bug.
        throw new Error(`a bill's payment was refused: ${result.kind}`);
    }
  } catch (error) {
    // One bill that can't be paid doesn't hold up the others.
    tally.errors += 1;
    deps.onError?.({ workspaceId: ws, billId: step.billId }, error);
    await deps.store.inWorkspace(ws, async (tx) => {
      const bill = await tx.bill(step.billId, true);
      if (bill === null || bill.status !== "open") return;
      await tx.noteBill(bill.id, {
        waitingFor: bill.waitingFor,
        waitingSince: bill.waitingSince,
        told: bill.told,
        limitsStopping: bill.limitsStopping,
        lookAt: instant(deps.clock.now() + SUPPLIER_ERROR_BACKOFF_MS),
      });
    });
  }
}

/** Rule 8: the bill stays unpaid, and the owner hears which limit to change. */
async function stoppedByRules(
  deps: SupplierRunnerDeps,
  ws: WorkspaceId,
  billId: string,
  seen: readonly CheckSeen[],
  tally: Tally,
): Promise<void> {
  const { passable, other } = limitsStopping(seen);
  if (!other && passable.every((l) => l === "velocity")) {
    // Many bills at once: the rest go as the hour allows, and nobody has to act.
    await deps.store.inWorkspace(ws, (tx) =>
      tx.noteBill(billId, {
        waitingFor: null,
        waitingSince: null,
        told: 0,
        lookAt: instant(deps.clock.now() + BUSY_RETRY_MS),
        limitsStopping: passable,
      }),
    );
    return;
  }
  const code = seen.find(
    (c) => c.outcome === "block" && !limitsStopping([c]).passable.length,
  )?.code;
  await waitFor(
    deps,
    ws,
    billId,
    other ? "rules" : "limit",
    HELD_REMIND_MS,
    passable,
    code ?? null,
    tally,
  );
}

/** Notes what a bill waits for, and says so if people haven't heard today. */
async function waitFor(
  deps: SupplierRunnerDeps,
  ws: WorkspaceId,
  billId: string,
  code: BillWait,
  againAfterMs: number,
  limits: readonly PassableLimit[],
  rule: string | null,
  tally: Tally,
): Promise<void> {
  const now = deps.clock.now();
  await deps.store.inWorkspace(ws, async (tx) => {
    const bill = await tx.bill(billId, true);
    if (bill === null || bill.status !== "open" || bill.payment?.live === true) return;
    const lookAt = instant(now + againAfterMs);
    if (tellNow(bill, code, now)) {
      await tell(tx, bill, code, now, lookAt, limits, rule);
      tally.told += 1;
    } else {
      await tx.noteBill(bill.id, {
        waitingFor: code,
        waitingSince: bill.waitingSince,
        told: bill.told,
        lookAt,
        limitsStopping: limits,
      });
    }
  });
}

async function tell(
  tx: SupplierRunnerTransaction,
  bill: BillRecord,
  code: BillWait,
  now: Instant,
  lookAt: Instant | null,
  limits: readonly PassableLimit[],
  rule: string | null,
): Promise<void> {
  const again = bill.waitingFor === code && bill.waitingSince !== null;
  await tx.noteBill(bill.id, {
    waitingFor: code,
    waitingSince: again ? bill.waitingSince : now,
    told: again ? bill.told + 1 : 1,
    lookAt,
    limitsStopping: limits,
  });
  await say(tx, bill, waitNotice({ ...bill, limitsStopping: limits }, code, rule));
}

const say = (tx: SupplierRunnerTransaction, bill: BillRecord, notice: Notice) =>
  tx.notify({ supplierId: bill.supplierId, billId: bill.id, ...notice, recorders: false });

/** Rule 13. "done" when it wrote something; else when to look again. */
async function regularDue(
  tx: SupplierRunnerTransaction,
  found: RegularRecord,
  now: Instant,
  today: LocalDay,
  tally: Tally,
): Promise<Instant | "done"> {
  const seen = regularStep(found, now);
  if (seen.kind === "wait") return seen.at;
  // Read again under a lock: a person may just have stopped it or given its
  // figure. The regular first, then its supplier, as recordRegularFigure does.
  const r = await tx.regular(found.id, true);
  if (r === null || r.stoppedAt !== null) return "done";
  const step = regularStep(r, now);
  if (step.kind === "wait") return step.at;
  const supplier = await tx.supplier(r.supplierId, true);
  // A stopped supplier owes nothing new; its next date is looked at in turn.
  if (supplier === null || supplier.stoppedAt !== null) {
    await tx.noteRegular(r.id, { doneThrough: step.due });
    return "done";
  }
  const ask = async (notice: Notice) => {
    await tx.notify({ supplierId: r.supplierId, billId: null, ...notice, recorders: true });
    tally.told += 1;
  };
  switch (step.kind) {
    case "remind":
      await tx.noteRegular(r.id, { figureDue: step.due, remindedOn: today });
      await ask(figureNotice(r.supplierName, r.branchName, step.due));
      return "done";
    case "missed":
      await tx.noteRegular(r.id, { doneThrough: step.through });
      await ask(missedNotice(r, step.due, step.many));
      return "done";
    case "make": {
      const branchOpen = r.branchId === null || (await tx.branch(r.branchId))?.closedAt === null;
      await tx.noteRegular(r.id, { doneThrough: step.due });
      if (!branchOpen || !(await tx.mayRecord(r.setBy))) {
        await ask({
          title: `${r.supplierName}'s regular bill was not made`,
          body: branchOpen
            ? "The person who set it up no longer records bills here. Stop it and set it up again."
            : "Its branch is closed. Stop it and set it up again for an open branch.",
        });
        return "done";
      }
      await tx.addBill({
        facts: {
          supplierId: r.supplierId,
          branchId: r.branchId,
          amountMinor: step.amountMinor,
          dueOn: step.due,
          invoiceNumber: null,
        },
        replacesBillId: null,
        recordedBy: r.setBy,
        key: `regular:${r.id}:${step.due}`,
        regularId: r.id,
      });
      tally.made += 1;
      return "done";
    }
  }
}
