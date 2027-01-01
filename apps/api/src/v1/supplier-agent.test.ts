/**
 * The supplier agent (ADR 0021, unit 65), from a recorded bill to the money
 * leaving, against a real schema and the mock rails: a restaurant's week, then
 * each rule about when it asks, waits, stops and tries again.
 */
import { MOCK_PAYOUT_FEE_MINOR } from "@ase/adapters";
import { SUPPLIER_BATCH, verifyIntentReceipt } from "@ase/application";
import { errorResponse, v1 } from "@ase/contracts";
import { IntentId, WorkspaceId, addDays, instant } from "@ase/domain";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HOUR, SupplierWorld, naira } from "../test-support/supplier-world.js";

let w: SupplierWorld;
beforeAll(async () => {
  w = await SupplierWorld.open();
});
beforeEach(() => w.business());

/** Day 0 is the Monday. */
const day = (n: number) => addDays(w.monday, n);
/** A question is asked again once the last one ends, a day and a moment later. */
const morning = (n: number): unknown => expect.stringMatching(new RegExp(`^${day(n)} (09|10):0`));
const error = async (res: Response) => ({
  status: res.status,
  ...errorResponse.parse(await res.json()).error,
});
const waiting = async (billId: string) => {
  const p = (await w.payments(billId)).at(-1);
  expect(p).toMatchObject({ status: "awaiting_approval" });
  return p!.id;
};

describe("a restaurant's week", () => {
  it("pays what the owner allowed on its due date, asks about the rest, and says why", async () => {
    const yaba = await w.branch("Yaba");
    const lekki = await w.branch("Lekki");
    const nkechi = await w.supplier("Mama Nkechi Foods", 150_000);
    const gas = await w.supplier("Gas King", 60_000);
    const packs = await w.supplier("Pack Plus", null);

    const fish = await w.bill(nkechi, 85_000, day(1), { invoiceNumber: "1042", branchId: yaba });
    const rice = await w.bill(nkechi, 60_000, day(2), { invoiceNumber: "1043", branchId: lekki });
    // The same bill again, without its number: a person looks at it.
    const twice = await w.bill(nkechi, 85_000, day(3), { branchId: yaba });
    // ₦145,000 of the week's ₦150,000 is taken by then.
    const oil = await w.bill(nkechi, 40_000, day(4), { invoiceNumber: "1051", branchId: yaba });
    const cylinder = await w.bill(gas, 30_000, day(3));
    const boxes = await w.bill(packs, 25_000, day(4));
    const nextWeek = await w.bill(nkechi, 85_000, day(8), {
      invoiceNumber: "1060",
      branchId: yaba,
    });
    const regular = await w.call(
      w.tunde,
      "POST",
      "/v1/regular-bills",
      { supplierId: gas.id, amount: naira(20_000), every: "week", firstDue: day(5) },
      randomUUID(),
    );
    expect(regular.status).toBe(201);

    const before = await w.wallet();
    await w.hours(w.at(day(0), 6), w.at(day(6), 23), async (t) => {
      // Bola answers what is waiting on Thursday at 2 pm; Ada says yes to Pack Plus then.
      if (t !== w.at(day(3), 14)) return;
      expect((await w.answer(w.a.approverId, await waiting(oil), "approve")).status).toBe(200);
      await w.approveSupplier(packs, 50_000);
    });

    const paidBy = async (bill: string) =>
      (await w.payments(bill)).map((p) => [p.made, p.status, p.auto, p.answers, p.sent]);
    expect(await paidBy(fish)).toEqual([[`${day(1)} 09:00`, "settled", true, 0, 1]]);
    expect(await paidBy(rice)).toEqual([[`${day(2)} 09:00`, "settled", true, 0, 1]]);
    expect(await paidBy(cylinder)).toEqual([[`${day(3)} 09:00`, "settled", true, 0, 1]]);
    // Asked the morning before it was due, and paid once Bola said yes.
    expect(await paidBy(oil)).toEqual([[`${day(3)} 09:00`, "settled", false, 1, 1]]);
    expect(await paidBy(boxes)).toEqual([[`${day(4)} 09:00`, "settled", true, 0, 1]]);
    // Asked three mornings, and nobody answered.
    expect(await paidBy(twice)).toEqual([2, 3, 4].map((n) => [morning(n), "expired", false, 0, 0]));
    expect(await paidBy(nextWeek)).toEqual([]);

    const paid = await w.bills("paid");
    const made = paid.find((b) => b.regularId !== null);
    expect(made).toMatchObject({ dueOn: day(5), amount: naira(20_000), recordedBy: w.tunde });
    expect(await paidBy(made!.id)).toEqual([[`${day(5)} 09:00`, "settled", true, 0, 1]]);
    expect(paid.map((b) => b.id).sort()).toEqual(
      [fish, rice, cylinder, oil, boxes, made!.id].sort(),
    );
    const sent = 85_000 + 60_000 + 30_000 + 40_000 + 25_000 + 20_000;
    expect(before - (await w.wallet())).toBe(BigInt(sent * 100) + 6n * MOCK_PAYOUT_FEE_MINOR);

    // Rule 19.
    const why = (id: string) => paid.find((b) => b.id === id)?.why;
    expect(why(fish)).toMatch(
      /^Paid Mama Nkechi Foods ₦85,000 for invoice 1042, Yaba branch, due \d+ \w+ \d{4}\. ₦85,000 of the ₦150,000 you allow them each week\. Recorded by Tunde\.$/,
    );
    expect(why(rice)).toContain("₦145,000 of the ₦150,000 you allow them each week.");
    expect(why(oil)).toContain("Approved by Bola. Recorded by Tunde.");

    expect(await w.told()).toEqual([
      "Pack Plus needs your yes",
      "A bill for Mama Nkechi Foods is still waiting",
    ]);

    // Every receipt checks out, and holds the bill's facts.
    for (const b of paid) {
      const checked = await verifyIntentReceipt(
        w.worker.verify,
        WorkspaceId(w.a.workspaceId),
        IntentId(b.payment!.id),
      );
      expect(checked).toMatchObject({ kind: "checked", result: { ok: true } });
    }
  });
});

describe("when it pays", () => {
  it("pays a late bill at once, once, and not before it is due", async () => {
    const s = await w.supplier("Gas King", 100_000);
    const soon = await w.bill(s, 10_000, day(1));
    await w.minuteAt(instant(w.at(day(1), 9) - 60_000));
    expect(await w.payments(soon)).toEqual([]);
    await w.minuteAt(w.at(day(1), 15));
    await w.minuteAt(w.at(day(1), 16));
    expect(await w.payments(soon)).toMatchObject([{ status: "settled", sent: 1 }]);
  });

  it("still pays when Claude's check can't answer, and listens when it does (rule 13a)", async () => {
    const s = await w.supplier("Gas King", 100_000);
    const silent = await w.bill(s, 10_000, day(1));
    w.checker.answer = { result: "error", reason: null, model: null, cached: false };
    await w.hours(w.at(day(1), 9), w.at(day(1), 9));
    expect(await w.payments(silent)).toMatchObject([{ status: "settled", auto: true, answers: 0 }]);

    const doubted = await w.bill(s, 11_000, day(2));
    w.checker.answer = {
      result: "unclear",
      reason: "Does not fit.",
      model: "fake-model",
      cached: false,
    };
    await w.hours(w.at(day(2), 9), w.at(day(2), 9));
    expect(await w.payments(doubted)).toMatchObject([{ status: "awaiting_approval", auto: false }]);

    const refused = await w.bill(s, 12_000, day(3));
    w.checker.answer = { ...w.checker.answer, result: "inconsistent" };
    await w.hours(w.at(day(3), 9), w.at(day(5), 9));
    expect((await w.payments(refused)).map((p) => p.status)).toEqual(
      Array<string>(3).fill("blocked"),
    );
    expect(await w.see(refused)).toMatchObject({ status: "open", waitingFor: "blocked" });
  });

  it("skips a new payee's 24 hours only when the owner confirmed the bank's name", async () => {
    const wait = (id: string) =>
      w.force("update payees set active_from = now() + interval '60 days' where id = $1", [id]);
    const sure = await w.supplier("Gas King", 100_000, { confirmPayeeName: "GAS KING LTD" });
    const unsure = await w.supplier("Pack Plus", 100_000);
    await wait(sure.payeeId);
    await wait(unsure.payeeId);
    const one = await w.bill(sure, 10_000, day(1));
    const two = await w.bill(unsure, 10_000, day(1));
    await w.hours(w.at(day(1), 9), w.at(day(1), 9));
    expect(await w.payments(one)).toMatchObject([{ status: "settled", auto: true }]);
    expect(await w.payments(two)).toEqual([]);
    expect(await w.see(two)).toMatchObject({ status: "open", waitingFor: "rules" });

    const wrong = await w.call(w.a.ownerId, "POST", `/v1/suppliers/${unsure.id}/approve`, {
      payeeId: unsure.payeeId,
      weeklyAllowance: naira(100_000),
      confirmPayeeName: "SOMEONE ELSE",
    });
    expect(await error(wrong)).toMatchObject({ status: 422, code: "validation_failed" });
    // The right name wakes the bill at once.
    await w.approveSupplier(unsure, 100_000, { confirmPayeeName: "PACK PLUS LTD" });
    await w.minuteAt(w.at(day(1), 10));
    expect(await w.payments(two)).toMatchObject([{ status: "settled" }]);
  });

  it("never pays above the two-person line by itself, whatever the owner allows a week", async () => {
    await w.business(2_000_000_000n);
    const s = await w.supplier("Cold Room Ltd", 9_000_000);
    const big = await w.bill(s, 5_500_000, day(2));
    await w.hours(w.at(day(1), 8), w.at(day(1), 10));
    const id = await waiting(big);
    expect((await w.answer(w.a.ownerId, id, "approve")).status).toBe(200);
    await w.minuteAt(w.at(day(1), 11));
    expect(await w.payments(big)).toMatchObject([{ status: "awaiting_approval", answers: 1 }]);
    expect((await w.answer(w.a.approverId, id, "approve")).status).toBe(403);
    const second = await w.person("owner", "Chidi");
    expect((await w.answer(second, id, "approve")).status).toBe(200);
    await w.minuteAt(w.at(day(1), 12));
    expect(await w.payments(big)).toMatchObject([{ status: "settled", answers: 2, sent: 1 }]);
  });
});

describe("when it does not pay", () => {
  it("a limit: nothing is paid, the owner hears on three mornings, and raising it pays", async () => {
    await w.supplier("Gas King", 10); // Makes the agent.
    await w.force(
      `update mandates m set single_cap_minor = 500000,
         approval_threshold_minor = 500000 from agents g
       where g.id = m.agent_id and g.is_supplier_agent and m.workspace_id = $1`,
      [w.a.workspaceId],
    );
    const s = await w.supplier("Pack Plus", 100_000);
    const bill = await w.bill(s, 10_000, day(1));
    await w.hours(w.at(day(1), 6), w.at(day(5), 12));
    expect(await w.payments(bill)).toEqual([]);
    expect(await w.told()).toEqual(Array<string>(3).fill("A limit stops a supplier's bill"));
    expect(await w.see(bill)).toMatchObject({ status: "open", waitingFor: "limit" });

    await w.db.query(
      `insert into mandates (workspace_id, agent_id, version, purpose, currency, period, budget_minor,
         single_cap_minor, approval_threshold_minor, payee_rules, max_requests_per_hour, active_from)
       select workspace_id, agent_id, version + 1, purpose, currency, period, budget_minor,
         1000000000, 60000000, payee_rules, max_requests_per_hour, now()
       from mandates m where m.workspace_id = $1
         and m.agent_id = (select id from agents where workspace_id = $1 and is_supplier_agent)`,
      [w.a.workspaceId],
    );
    await w.minuteAt(w.at(day(5), 13));
    expect(await w.payments(bill)).toMatchObject([{ status: "settled", auto: true }]);
  });

  it("new bank details: waits for a fresh yes, which always waits 24 hours", async () => {
    const s = await w.supplier("Gas King", 100_000);
    const bill = await w.bill(s, 10_000, day(2));
    const fresh = await w.payee("Gas King", s.payeeId);
    await w.force("update suppliers set payee_id = $2 where id = $1", [s.id, fresh]);
    await w.hours(w.at(day(1), 8), w.at(day(2), 10));
    expect(await w.payments(bill)).toEqual([]);
    expect(await w.see(bill)).toMatchObject({ waitingFor: "new_bank_details" });
    const res = await w.call(w.a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, {
      payeeId: fresh,
      weeklyAllowance: naira(100_000),
      confirmPayeeName: "GAS KING LTD",
    });
    expect(await error(res)).toMatchObject({ status: 422 });
    await w.approveSupplier({ ...s, payeeId: fresh }, 100_000);
    await w.minuteAt(w.at(day(2), 11));
    expect(await w.payments(bill)).toMatchObject([{ status: "settled" }]);
  });

  it("paused: starts nothing and says nothing, and starting it again pays", async () => {
    const s = await w.supplier("Gas King", 100_000);
    const bill = await w.bill(s, 10_000, day(1));
    const set = (status: string) =>
      w.db.query("update agents set status = $2 where workspace_id = $1 and is_supplier_agent", [
        w.a.workspaceId,
        status,
      ]);
    await set("paused");
    await w.hours(w.at(day(1), 8), w.at(day(1), 12));
    expect(await w.payments(bill)).toEqual([]);
    expect(await w.told()).toEqual([]);
    await set("active");
    await w.minuteAt(w.at(day(1), 13));
    expect(await w.payments(bill)).toMatchObject([{ status: "settled" }]);
  });

  it("no answer after three mornings: stops, until a person says try again", async () => {
    const s = await w.supplier("Gas King", 0);
    const bill = await w.bill(s, 10_000, day(1));
    await w.hours(w.at(day(0), 8), w.at(day(5), 12));
    expect((await w.payments(bill)).map((p) => [p.made, p.status])).toEqual(
      [0, 1, 2].map((n) => [morning(n), "expired"]),
    );
    expect(await w.see(bill)).toMatchObject({ status: "open", waitingFor: "no_answer" });
    expect((await w.call(w.tunde, "POST", `/v1/supplier-bills/${bill}/try-again`)).status).toBe(
      200,
    );
    await w.minuteAt(w.at(day(5), 13));
    expect((await w.answer(w.a.ownerId, await waiting(bill), "approve")).status).toBe(200);
    await w.minuteAt(w.at(day(5), 14));
    expect((await w.payments(bill)).at(-1)).toMatchObject({ status: "settled", sent: 1 });
  });

  it("a no closes the bill, and gives its invoice number back", async () => {
    const s = await w.supplier("Gas King", 0);
    const bill = await w.bill(s, 10_000, day(1), { invoiceNumber: "A7" });
    await w.minuteAt(w.at(day(0), 9));
    expect((await w.answer(w.a.approverId, await waiting(bill), "decline")).status).toBe(200);
    await w.hours(w.at(day(0), 10), w.at(day(2), 10));
    expect(await w.payments(bill)).toMatchObject([{ status: "rejected", live: false, sent: 0 }]);
    expect(await w.see(bill)).toMatchObject({ status: "declined", why: null });
    await w.bill(s, 9_000, day(3), { invoiceNumber: "A7" });
  });
});

describe("who may do what about a bill that is out", () => {
  it("nobody cancels or corrects it, and only an owner answers their own", async () => {
    const s = await w.supplier("Gas King", 0);
    const mine = await w.bill(s, 10_000, day(1), { by: w.a.ownerId });
    const payerToo = await w.person("payer", "Femi");
    const theirs = await w.bill(s, 12_000, day(1), { by: payerToo });
    await w.db.query(
      "update members set role = 'approver', approval_limit_minor = 500000000 where workspace_id = $1 and user_id = $2",
      [w.a.workspaceId, payerToo],
    );
    await w.minuteAt(w.at(day(0), 9));
    const id = await waiting(theirs);

    expect(
      await error(await w.call(w.tunde, "POST", `/v1/supplier-bills/${mine}/cancel`)),
    ).toMatchObject({ status: 409, code: "conflict" });
    const correct = await w.call(
      w.tunde,
      "POST",
      "/v1/supplier-bills",
      { supplierId: s.id, amount: naira(9_000), dueOn: day(1), replaces: mine },
      randomUUID(),
    );
    expect(await error(correct)).toMatchObject({ status: 409, code: "conflict" });

    expect(await error(await w.answer(payerToo, id, "approve"))).toMatchObject({ status: 403 });
    expect((await w.answer(w.a.ownerId, await waiting(mine), "approve")).status).toBe(200);

    // A stopped supplier's bill is not approved either.
    expect((await w.call(w.a.ownerId, "POST", `/v1/suppliers/${s.id}/stop`)).status).toBe(200);
    expect(await error(await w.answer(w.a.approverId, id, "approve"))).toMatchObject({
      status: 409,
    });
    expect((await w.answer(w.a.approverId, id, "decline")).status).toBe(200);
    expect(await w.see(theirs)).toMatchObject({ status: "declined" });
    expect(
      await error(await w.call(w.tunde, "POST", `/v1/supplier-bills/${theirs}/try-again`)),
    ).toMatchObject({ status: 409 });
  });
});

describe("regular bills", () => {
  const setUp = async (body: object, key = randomUUID()) =>
    w.call(w.tunde, "POST", "/v1/regular-bills", body, key);

  it("a changing one asks for its figure, takes it once, and moves on when nobody gives it", async () => {
    const s = await w.supplier("Eko Diesel", 100_000);
    const key = randomUUID();
    const body = { supplierId: s.id, every: "week", firstDue: day(4) };
    const made = v1.regularBillItem.parse(await (await setUp(body, key)).json());
    expect((await setUp(body, key)).status).toBe(200);
    expect((await setUp({ ...body, every: "month" }, key)).status).toBe(409);
    expect(made).toMatchObject({ amount: null, nextDue: day(4) });

    await w.hours(w.at(day(0), 8), w.at(day(2), 12));
    expect(await w.told(w.tunde)).toEqual(["How much is Eko Diesel's bill?"]);
    const figure = (dueOn: string, k = randomUUID()) =>
      w.call(
        w.tunde,
        "POST",
        `/v1/regular-bills/${made.id}/figure`,
        { dueOn, amount: naira(42_000) },
        k,
      );
    expect(await error(await figure(day(5)))).toMatchObject({ status: 422 });
    const once = randomUUID();
    const first = await figure(day(4), once);
    expect(first.status).toBe(201);
    const bill = v1.supplierBillItem.parse(await first.json());
    expect((await figure(day(4), once)).status).toBe(200);
    expect((await figure(day(4))).status).toBe(422);

    // The next week nobody answers: asked three times, then told, then the week after.
    await w.hours(w.at(day(2), 13), w.at(day(13), 12));
    expect(await w.payments(bill.id)).toMatchObject([{ status: "settled", auto: true }]);
    expect(await w.told(w.tunde)).toEqual([
      ...Array<string>(4).fill("How much is Eko Diesel's bill?"),
      "No amount was given for Eko Diesel",
    ]);
    const { items } = v1.regularBillsResponse.parse(
      await (await w.call(w.tunde, "GET", "/v1/regular-bills")).json(),
    );
    expect(items).toMatchObject([{ id: made.id, nextDue: day(18) }]);

    expect((await w.call(w.tunde, "POST", `/v1/regular-bills/${made.id}/stop`)).status).toBe(200);
    await w.hours(w.at(day(15), 8), w.at(day(15), 12));
    expect((await w.told(w.tunde)).length).toBe(5);
  });

  it("is not made for a person who left or a closed branch", async () => {
    const branchId = await w.branch("Yaba");
    const s = await w.supplier("Gas King", 100_000);
    await setUp({
      supplierId: s.id,
      branchId,
      amount: naira(5_000),
      every: "week",
      firstDue: day(3),
    });
    await w.call(w.a.ownerId, "POST", `/v1/branches/${branchId}/close`);
    await w.hours(w.at(day(0), 8), w.at(day(3), 12));
    expect(await w.bills("open")).toEqual([]);
    expect(await w.told()).toEqual(["Gas King's regular bill was not made"]);
  });
});

describe("found in review", () => {
  it("one payment that can't be finished doesn't hold up the other bills", async () => {
    const s = await w.supplier("Gas King", 100_000);
    const stuck = await w.bill(s, 10_000, day(1));
    await w.minuteAt(w.at(day(1), 9));
    const first = (await w.payments(stuck))[0]!;
    // As after a crash during Claude's check, with a key that no longer matches.
    await w.force(
      `update spend_intents set status = 'evaluating', request_hash = repeat('0', 64)
       where id = $1`,
      [first.id],
    );
    await w.force("update supplier_bills set status = 'open', closed_at = null where id = $1", [
      stuck,
    ]);
    const other = await w.bill(s, 12_000, day(1));
    await w.hours(w.at(day(1), 10), w.at(day(1), 12));
    expect(await w.payments(other)).toMatchObject([{ status: "settled" }]);
    expect(await w.payments(stuck)).toHaveLength(1);
  });

  it("a question nobody answers ends after three, even for a bill inside the allowance", async () => {
    const s = await w.supplier("Gas King", 100_000);
    w.checker.answer = {
      result: "unclear",
      reason: "Not sure.",
      model: "fake-model",
      cached: false,
    };
    const bill = await w.bill(s, 10_000, day(1));
    await w.hours(w.at(day(1), 8), w.at(day(7), 12));
    expect((await w.payments(bill)).map((p) => p.status)).toEqual(Array(3).fill("expired"));
    expect(await w.see(bill)).toMatchObject({ status: "open", waitingFor: "no_answer" });
  });

  it("a bill a person declined and someone records again asks again", async () => {
    const s = await w.supplier("Gas King", 9_000);
    const bill = await w.bill(s, 10_000, day(1));
    await w.minuteAt(w.at(day(0), 9));
    expect((await w.answer(w.a.approverId, await waiting(bill), "decline")).status).toBe(200);
    await w.approveSupplier(s, 100_000);
    const again = await w.bill(s, 10_000, day(1));
    await w.minuteAt(w.at(day(1), 9));
    expect(await w.payments(again)).toMatchObject([{ status: "awaiting_approval", auto: false }]);
  });

  it("regular dates that passed while the agent was paused are told once, not paid", async () => {
    const s = await w.supplier("Gas King", 1_000_000);
    const body = { supplierId: s.id, amount: naira(5_000), every: "week", firstDue: day(3) };
    expect((await w.call(w.tunde, "POST", "/v1/regular-bills", body, randomUUID())).status).toBe(
      201,
    );
    const set = (status: string) =>
      w.db.query("update agents set status = $2 where workspace_id = $1 and is_supplier_agent", [
        w.a.workspaceId,
        status,
      ]);
    await set("paused");
    await w.minuteAt(w.at(day(0), 9));
    // The database gives bills their dates by its own clock, so move the regular back instead.
    await w.force(
      "update supplier_regulars set first_due = first_due - 140 where workspace_id = $1",
      [w.a.workspaceId],
    );
    await set("active");
    const other = await w.bill(s, 7_000, day(0));
    await w.hours(w.at(day(0), 10), w.at(day(0), 11));
    expect(await w.payments(other)).toMatchObject([{ status: "settled" }]);
    expect(await w.told()).toEqual(["Gas King's regular bills were missed"]);
    // The next one, due on the Thursday, is made as usual.
    expect((await w.bills("open")).map((b) => b.dueOn)).toEqual([day(3)]);
  });
});

it("one tick pays more businesses than it claims at once, side by side", async () => {
  const bills: string[] = [];
  for (let n = 0; n < SUPPLIER_BATCH + 2; n += 1) {
    if (n > 0) await w.business();
    bills.push(await w.bill(await w.supplier("Gas King", 100_000), 10_000, day(1)));
  }
  let now = 0;
  let most = 0;
  w.checker.gate = async () => {
    now += 1;
    most = Math.max(most, now);
    await new Promise((r) => setTimeout(r, 30));
    now -= 1;
  };
  w.now = w.at(day(1), 9);
  expect((await w.deps.suppliers.run()).submitted).toBeGreaterThanOrEqual(bills.length);
  w.checker.gate = () => Promise.resolve();
  expect(most).toBeGreaterThan(1);
  for (const id of bills) expect(await w.payments(id)).toMatchObject([{ status: "approved" }]);
});

it("a bill nothing changed is not looked at every minute", async () => {
  const s = await w.supplier("Gas King", 100_000);
  await w.bill(s, 10_000, day(3));
  await w.hours(w.at(day(0), 8), w.at(day(0), 8));
  const { rows } = await w.db.query<{ next: Date }>(
    "select next_run_at as next from supplier_runner where workspace_id = $1",
    [w.a.workspaceId],
  );
  expect(rows[0]!.next.getTime()).toBe(w.at(day(3), 9));
  w.now = instant(w.at(day(0), 8) + HOUR);
  expect(await w.deps.suppliers.run()).toMatchObject({ looked: 0 });
});
