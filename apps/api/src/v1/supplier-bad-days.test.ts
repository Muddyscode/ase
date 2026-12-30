/**
 * 1,000 bad-day runs (ADR 0021, unit 65): each run is one bill on a day when
 * the bank fails at random, the server stops before and after it saves, two
 * ticks run at once, Claude's check sometimes can't answer, and people cancel,
 * approve and press "try again" in the middle of it.
 *
 * At the end, what the bills say is compared with what the mock banks really
 * sent. The one thing that must never happen: a bill paid twice. The second:
 * a bill that says "open" with nothing under way, when its money has left.
 */
import {
  mockTransfers,
  randomFaults,
  seededRandom,
  type Database,
  type MockTransfers,
  type Sql,
} from "@ase/adapters";
import { tickWorker, type Timer } from "@ase/application";
import { addDays, instant } from "@ase/domain";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { HOUR, SupplierWorld } from "../test-support/supplier-world.js";

const DAYS = 40;
const BILLS_A_DAY = 25;
const FAULT_RATE = 0.3;
const CRASH_RATE = 0.05;

class Crash extends Error {}

/** Provider deadlines fire on the next turn: a mock that hangs always loses. */
const fastTimer: Timer = {
  after(ms) {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      if (ms >= 2_000) handle = setTimeout(resolve, 0);
    });
    return { elapsed, cancel: () => clearTimeout(handle) };
  },
};

const random = seededRandom(65);
let bad = false;
const crash = (when: string) => {
  if (bad && random() < CRASH_RATE / 2) throw new Crash(`stopped ${when} saving`);
};

/** Stops inside a transaction, which undoes it, or right after it was saved. */
const crashing = (db: Database): Database => {
  const transaction = async <T>(fn: (tx: Sql) => Promise<T>): Promise<T> => {
    const result = await db.transaction(async (tx) => {
      const r = await fn(tx);
      crash("before");
      return r;
    });
    crash("after");
    return result;
  };
  return { query: (text, params) => transaction((tx) => tx.query(text, params)), transaction };
};

let w: SupplierWorld;
let banks: MockTransfers[];
beforeAll(async () => {
  // Every crash is logged as the hosted worker logs it; a thousand are noise.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const plan = randomFaults(random, FAULT_RATE);
  const faults = (op: Parameters<typeof plan>[0]) => (bad ? plan(op) : "ok");
  banks = ["mock-transfer-a", "mock-transfer-b"].map((id) =>
    mockTransfers({ id, timer: fastTimer, faults }),
  );
  w = await SupplierWorld.open({
    wrap: crashing,
    timer: fastTimer,
    rails: (real) => ({ ...real, transfers: banks }),
  });
  await w.business(100_000_000_000n);
});
afterAll(() => {
  vi.restoreAllMocks();
});

/** One tick of the hosted worker. A crash ends it; the next minute carries on. */
const tick = async () => {
  await w.deps.member.expireHeld().catch(() => undefined);
  await w.deps.suppliers.run().catch(() => undefined);
  await tickWorker(w.worker).catch(() => undefined);
};

it(`${DAYS * BILLS_A_DAY} bad-day runs pay no bill twice`, async () => {
  const suppliers = [
    await w.supplier("Mama Nkechi Foods", 1_000_000),
    await w.supplier("Gas King", 1_000_000),
    // Always asks, so people are part of it too.
    await w.supplier("Pack Plus", 0),
  ];
  const bills: string[] = [];
  let pressed = 0;
  for (let d = 0; d < DAYS; d += 1) {
    const due = addDays(w.monday, d);
    bad = false;
    const today: string[] = [];
    for (let n = 0; n < BILLS_A_DAY; n += 1) {
      const s = suppliers[n % 5 === 4 ? 2 : n % 2]!;
      // A different amount each time, so none looks like a repeat.
      today.push(await w.bill(s, 1_000 + bills.length + n, due));
    }
    bills.push(...today);
    bad = true;
    for (const hour of [9, 11, 14, 20]) {
      w.now = instant(w.at(due, hour) + Math.floor(random() * 50) * 60_000);
      // Two at once, as when one tick takes longer than a minute.
      if (random() < 0.4) await Promise.all([tick(), tick()]);
      else await tick();
      w.now = instant(w.now + 60_000);
      await tick();

      const { rows: held } = await w.db.query<{ id: string }>(
        `select id::text from spend_intents
           where workspace_id = $1 and status = 'awaiting_approval'
             and idempotency_key like 'supplier-bill:%'`,
        [w.a.workspaceId],
      );
      for (const { id } of held) {
        if (random() < 0.7) await w.answer(w.a.ownerId, id, "approve").catch(() => undefined);
      }
      // Mostly a bill of these last days, where a press can still change something.
      const one = bills.at(-1 - Math.floor(random() * 50)) ?? bills[0]!;
      const what = random() < 0.2 ? "cancel" : "try-again";
      await w.call(w.tunde, "POST", `/v1/supplier-bills/${one}/${what}`);
      pressed += 1;
    }
  }

  // The bad days end: everything still under way finishes.
  bad = false;
  const last = w.now;
  for (let h = 1; h <= 60; h += 1) {
    w.now = instant(last + h * HOUR);
    await tick();
  }

  const { rows } = await w.db.query<{
    bill: string;
    status: string;
    intents: string[];
    live: string[];
  }>(
    `select b.id::text as bill, b.status,
              coalesce(array_agg(t.intent_id::text) filter (where t.intent_id is not null), '{}') as intents,
              coalesce(array_agg(i.status) filter (where t.live), '{}') as live
       from supplier_bills b
       left join supplier_bill_attempts t on t.bill_id = b.id
       left join spend_intents i on i.id = t.intent_id
       where b.workspace_id = $1 group by b.id`,
    [w.a.workspaceId],
  );
  expect(rows).toHaveLength(DAYS * BILLS_A_DAY);
  const seen = rows.map((r) => ({
    ...r,
    sent: r.intents.reduce((n, id) => n + banks.reduce((m, b) => m + b.movedFor(id), 0), 0),
  }));
  const count = (f: (r: (typeof seen)[number]) => boolean) => seen.filter(f).length;
  console.log(
    JSON.stringify({
      bills: seen.length,
      paid: count((r) => r.status === "paid"),
      cancelled: count((r) => r.status === "cancelled"),
      forAPerson: count((r) => r.status === "open" && r.live.length > 0),
      stoppedTrying: count((r) => r.status === "open" && r.live.length === 0),
      triedMoreThanOnce: count((r) => r.intents.length > 1),
      pressed,
    }),
  );

  expect(seen.filter((r) => r.sent > 1)).toEqual([]);
  expect(seen.filter((r) => r.status === "paid" && r.sent !== 1)).toEqual([]);
  expect(seen.filter((r) => r.status === "cancelled" && r.sent !== 0)).toEqual([]);
  // Money left and the bank never said so: a person has it, and nothing tries again.
  expect(
    seen.filter((r) => r.status === "open" && r.sent > 0 && r.live[0] !== "needs_attention"),
  ).toEqual([]);
  // The bad days did happen, and most bills were still paid.
  expect(count((r) => r.intents.length > 1)).toBeGreaterThan(10);
  expect(count((r) => r.status === "paid")).toBeGreaterThan(DAYS * BILLS_A_DAY * 0.8);
}, 900_000);
