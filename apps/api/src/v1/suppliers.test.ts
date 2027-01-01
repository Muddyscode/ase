/**
 * Branches, suppliers and bills against a real schema (PGlite, every
 * migration): who may do what, the owner's yes and when it ends, a retry
 * that records one bill, and what the rules say about each open bill.
 */
import type { Clock } from "@ase/application";
import { supabaseTokenVerifier, systemTimer } from "@ase/adapters";
import { errorResponse, v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import { instant } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps } from "../deps.js";
import { fakeChecker } from "../test-support/fake-checker.js";
import { pgliteDatabase } from "../test-support/pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const clock: Clock = { now: () => instant(Date.now()) };
const DAY = 86_400_000;

let db: PGlite;
let app: Hono;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;
let developer: string;
let approver: string;
let sign: (sub: string, minutesAgo?: number) => Promise<string>;
/** How long ago the caller signed in, in minutes. */
let signedIn = 1;

/** A Lagos day `days` from today, as YYYY-MM-DD. */
const lagosDay = (days: number) =>
  new Date(Date.now() + 3_600_000 + days * DAY).toISOString().slice(0, 10);

async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  ws: SeededWorkspace = a,
  key?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await sign(user, signedIn)}`,
    [v1.WORKSPACE_HEADER]: ws.workspaceId,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key !== undefined) headers["idempotency-key"] = key;
  return app.request(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const code = async (res: Response) => errorResponse.parse(await res.json()).error;

async function memberOfA(role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [id]);
  await db.query(
    "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, $3, $4)",
    [a.workspaceId, id, role, role === "approver" ? 100_000_000 : null],
  );
  return id;
}

const naira = (n: number) => ({ minor: String(n * 100), currency: "NGN" });

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Adaeze Home");
  b = await seedWorkspace(db, "Other Ltd");
  payer = await memberOfA("payer");
  developer = await memberOfA("developer");
  approver = await memberOfA("approver");
  const keys = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
  sign = (sub, minutesAgo = 1) => {
    const nowS = Math.floor(Date.now() / 1000);
    return new SignJWT({
      role: "authenticated",
      amr: [{ method: "password", timestamp: nowS - minutesAgo * 60 }],
    })
      .setProtectedHeader({ alg: "ES256", kid: "t1" })
      .setSubject(sub)
      .setIssuer(`${PROJECT}/auth/v1`)
      .setAudience("authenticated")
      .setIssuedAt(nowS - 60)
      .setExpirationTime(nowS + 600)
      .sign(keys.privateKey);
  };
  const tokens = supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  const pg = pgliteDatabase(db);
  const wired = workerDeps(pg, systemTimer, clock, {});
  app = createApp(
    buildDeps(pg, {
      clock,
      checker: fakeChecker(),
      tokens,
      execution: wired,
      receipts: wired.verify,
    }),
  );
});

let account = 0;
async function newPayee(label: string, replaces: string | null = null, ws = a) {
  account += 1;
  const id = randomUUID();
  await db.query(
    `insert into payees (id, workspace_id, kind, label, bank_code, account_number, verified_name,
       added_by, replaces_payee_id, active_from)
     values ($1, $2, 'bank_account', $3, '058', $4, 'NKECHI FOODS LTD', $5, $6, now())`,
    [id, ws.workspaceId, label, String(6_000_000_000 + account), ws.ownerId, replaces],
  );
  return id;
}

async function newSupplier(allowance: number | null, by = a.ownerId) {
  const payeeId = await newPayee("Mama Nkechi Foods");
  const res = await call(by, "POST", "/v1/suppliers", {
    payeeId,
    ...(allowance === null ? {} : { weeklyAllowance: naira(allowance) }),
  });
  expect(res.status).toBe(201);
  return v1.supplierItem.parse(await res.json());
}

async function newBranch(name: string) {
  const res = await call(a.ownerId, "POST", "/v1/branches", { name });
  expect(res.status).toBe(201);
  return v1.branchItem.parse(await res.json());
}

const post = (body: Record<string, unknown>, key: string = randomUUID(), by = a.ownerId) =>
  call(by, "POST", "/v1/supplier-bills", body, a, key);

async function newBill(body: Record<string, unknown>, by = a.ownerId) {
  const res = await post(body, randomUUID(), by);
  expect(res.status).toBe(201);
  return v1.supplierBillItem.parse(await res.json());
}

async function bills(status = "open", by = a.ownerId) {
  const res = await call(by, "GET", `/v1/supplier-bills?status=${status}`);
  expect(res.status).toBe(200);
  return v1.supplierBillsResponse.parse(await res.json()).items;
}

/** A Monday in the future, so a test's week never depends on today. */
const monday = (() => {
  const today = new Date(`${lagosDay(0)}T00:00:00Z`).getUTCDay();
  return ((8 - today) % 7) + 14;
})();

describe("who may do what", () => {
  it("lets everyone but developers see, owners decide, and payers record", async () => {
    const s = await newSupplier(150_000);
    const bill = { supplierId: s.id, amount: naira(10_000), dueOn: lagosDay(3) };
    for (const path of ["/v1/branches", "/v1/suppliers", "/v1/supplier-bills"]) {
      expect((await call(developer, "GET", path)).status).toBe(403);
      expect((await call(approver, "GET", path)).status).toBe(200);
    }
    for (const who of [payer, approver, developer]) {
      expect((await call(who, "POST", "/v1/branches", { name: "Ikeja" })).status).toBe(403);
      expect((await call(who, "POST", `/v1/suppliers/${s.id}/stop`)).status).toBe(403);
      const yes = { payeeId: s.payeeId, weeklyAllowance: naira(900_000) };
      expect((await call(who, "POST", `/v1/suppliers/${s.id}/approve`, yes)).status).toBe(403);
    }
    for (const who of [approver, developer]) {
      expect((await post(bill, randomUUID(), who)).status).toBe(403);
      expect((await call(who, "POST", "/v1/suppliers", { payeeId: s.payeeId })).status).toBe(403);
    }
    const recorded = await newBill(bill, payer);
    expect(recorded.recordedBy).toBe(payer);
    expect((await call(approver, "POST", `/v1/supplier-bills/${recorded.id}/cancel`)).status).toBe(
      403,
    );
  });

  it("turns agent keys away from every route", async () => {
    for (const [method, path] of [
      ["GET", "/v1/branches"],
      ["GET", "/v1/suppliers"],
      ["GET", "/v1/supplier-bills"],
      ["POST", "/v1/supplier-bills"],
      ["POST", `/v1/suppliers/${randomUUID()}/approve`],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { authorization: `Bearer ase_sk_${randomBytes(24).toString("hex")}` },
      });
      expect(res.status).toBe(403);
    }
  });

  it("keeps workspaces apart", async () => {
    const s = await newSupplier(150_000);
    const yes = { payeeId: s.payeeId, weeklyAllowance: naira(1) };
    expect((await call(b.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, yes, b)).status).toBe(
      404,
    );
    const list = await call(b.ownerId, "GET", "/v1/suppliers", undefined, b);
    expect(v1.suppliersResponse.parse(await list.json()).items).toEqual([]);
    const theirs = await call(b.ownerId, "POST", "/v1/suppliers", { payeeId: s.payeeId }, b);
    expect(theirs.status).toBe(422);
    const bill = { supplierId: s.id, amount: naira(1), dueOn: lagosDay(1) };
    const res = await call(b.ownerId, "POST", "/v1/supplier-bills", bill, b, randomUUID());
    expect((await code(res)).code).toBe("validation_failed");
  });
});

describe("branches", () => {
  it("adds one, refuses the name twice, and frees it when closed", async () => {
    const yaba = await newBranch("  Yaba ");
    expect(yaba.name).toBe("Yaba");
    const again = await call(a.ownerId, "POST", "/v1/branches", { name: "yaba" });
    expect(again.status).toBe(409);
    for (let i = 0; i < 2; i += 1) {
      const res = await call(a.ownerId, "POST", `/v1/branches/${yaba.id}/close`);
      expect(v1.branchItem.parse(await res.json()).closedAt).not.toBeNull();
    }
    await newBranch("Yaba");
    const list = await call(payer, "GET", "/v1/branches");
    const { items } = v1.branchesResponse.parse(await list.json());
    expect(items.filter((i) => i.name === "Yaba").map((i) => i.closedAt === null)).toEqual([
      true,
      false,
    ]);
    expect((await call(a.ownerId, "POST", "/v1/branches/nope/close")).status).toBe(404);
  });
});

describe("suppliers", () => {
  it("is approved at once by an owner, and once only", async () => {
    const s = await newSupplier(150_000);
    expect(s).toMatchObject({
      standing: "approved",
      weeklyAllowance: naira(150_000),
      approvedBy: a.ownerId,
      verifiedName: "NKECHI FOODS LTD",
    });
    const again = await call(a.ownerId, "POST", "/v1/suppliers", { payeeId: s.payeeId });
    expect(again.status).toBe(409);
  });

  it("is only a suggestion from a payer, until an owner says yes", async () => {
    const payeeId = await newPayee("Ice Block Co");
    const withMoney = { payeeId, weeklyAllowance: naira(50_000) };
    expect((await call(payer, "POST", "/v1/suppliers", withMoney)).status).toBe(403);
    const s = await newSupplier(null, payer);
    expect(s).toMatchObject({ standing: "needs_yes", weeklyAllowance: null, addedBy: payer });
    const bill = await newBill({ supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) });
    expect(bill.plan?.askBecause).toContain("supplier_needs_yes");

    const yes = { payeeId: s.payeeId, weeklyAllowance: naira(50_000) };
    const res = await call(a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, yes);
    expect(v1.supplierItem.parse(await res.json()).standing).toBe("approved");
    expect((await bills()).find((i) => i.id === bill.id)?.plan?.askBecause).toEqual([]);
  });

  it("records one yes for a double tap, and a new one for a new amount", async () => {
    const s = await newSupplier(null);
    const yes = (n: number) =>
      call(a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, {
        payeeId: s.payeeId,
        weeklyAllowance: naira(n),
      });
    await Promise.all([yes(50_000), yes(50_000)]);
    await yes(80_000);
    const { rows } = await db.query<{ n: string }>(
      "select weekly_allowance_minor::text as n from supplier_terms where supplier_id = $1 order by version",
      [s.id],
    );
    expect(rows.map((r) => r.n)).toEqual(["5000000", "8000000"]);
  });

  it("asks the owner again when its bank details change", async () => {
    const s = await newSupplier(150_000);
    const bill = await newBill({ supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) });
    const changed = await newPayee("Mama Nkechi Foods", s.payeeId);
    const list = await call(a.ownerId, "GET", "/v1/suppliers");
    const now = v1.suppliersResponse.parse(await list.json()).items.find((i) => i.id === s.id);
    expect(now).toMatchObject({ standing: "new_bank_details", payeeId: changed });
    expect((await bills()).find((i) => i.id === bill.id)?.plan?.askBecause).toContain(
      "new_bank_details",
    );

    // A yes given to the old account doesn't count for the new one.
    const path = `/v1/suppliers/${s.id}/approve`;
    const weeklyAllowance = naira(150_000);
    const stale = await call(a.ownerId, "POST", path, { payeeId: s.payeeId, weeklyAllowance });
    expect(stale.status).toBe(409);
    const fresh = await call(a.ownerId, "POST", path, { payeeId: changed, weeklyAllowance });
    expect(v1.supplierItem.parse(await fresh.json()).standing).toBe("approved");
  });

  it("stops, takes no new bills, and starts again with a new yes", async () => {
    const s = await newSupplier(150_000);
    const facts = { supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) };
    const bill = await newBill(facts);
    for (let i = 0; i < 2; i += 1) {
      const res = await call(a.ownerId, "POST", `/v1/suppliers/${s.id}/stop`);
      expect(v1.supplierItem.parse(await res.json()).standing).toBe("stopped");
    }
    expect((await post({ ...facts, amount: naira(6_000) })).status).toBe(409);
    expect((await bills()).find((i) => i.id === bill.id)?.plan?.askBecause).toContain(
      "supplier_stopped",
    );
    const yes = { payeeId: s.payeeId, weeklyAllowance: naira(150_000) };
    const res = await call(a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, yes);
    expect(v1.supplierItem.parse(await res.json()).standing).toBe("approved");
  });

  it("needs a fresh sign-in to allow more than ₦5,000,000 a week", async () => {
    const s = await newSupplier(null);
    const yes = (n: number) =>
      call(a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, {
        payeeId: s.payeeId,
        weeklyAllowance: naira(n),
      });
    const payeeId = await newPayee("Big Farm");
    signedIn = 60;
    try {
      expect((await yes(5_000_000)).status).toBe(200);
      const refused = await yes(5_000_001);
      expect(refused.status).toBe(401);
      expect((await code(refused)).code).toBe("fresh_sign_in_required");
      const added = { payeeId, weeklyAllowance: naira(6_000_000) };
      expect((await call(a.ownerId, "POST", "/v1/suppliers", added)).status).toBe(401);
    } finally {
      signedIn = 1;
    }
    expect((await yes(6_000_000)).status).toBe(200);
  });

  it("pays nothing by itself once its payee is removed, and keeps its invoices", async () => {
    const s = await newSupplier(150_000);
    const facts = { supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) };
    const bill = await newBill({ ...facts, invoiceNumber: "501" });
    // An owner may remove a payee straight in the database (0004).
    await db.query("update payees set status = 'disabled' where id = $1", [s.payeeId]);

    const now = async () => {
      const list = await call(a.ownerId, "GET", "/v1/suppliers");
      return v1.suppliersResponse.parse(await list.json()).items.find((i) => i.id === s.id);
    };
    expect((await now())?.standing).toBe("payee_removed");
    expect((await bills()).find((i) => i.id === bill.id)?.plan?.askBecause).toContain(
      "payee_removed",
    );
    const yes = { payeeId: s.payeeId, weeklyAllowance: naira(150_000) };
    const res = await call(a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, yes);
    expect(res.status).toBe(409);

    // Saving the same account again brings back the same supplier, unapproved.
    const back = randomUUID();
    await db.query(
      `insert into payees (id, workspace_id, kind, label, bank_code, account_number,
         verified_name, added_by, active_from)
       select $1, workspace_id, kind, label, bank_code, account_number, verified_name,
         added_by, now() from payees where id = $2`,
      [back, s.payeeId],
    );
    expect(await now()).toMatchObject({ standing: "new_bank_details", payeeId: back });
    expect((await post({ ...facts, invoiceNumber: "501" })).status).toBe(409);
  });

  it("only takes a live bank account payee", async () => {
    for (const payeeId of [randomUUID(), b.payeeId]) {
      const res = await call(a.ownerId, "POST", "/v1/suppliers", { payeeId });
      expect((await code(res)).details).toMatchObject({ field: "payeeId" });
    }
  });
});

describe("bills", () => {
  it("records what is owed, and says it would pay by itself", async () => {
    const s = await newSupplier(150_000);
    const branch = await newBranch("Lekki");
    const bill = await newBill(
      {
        supplierId: s.id,
        branchId: branch.id,
        amount: naira(85_000),
        dueOn: lagosDay(monday + 4),
        invoiceNumber: "1042",
      },
      payer,
    );
    expect(bill).toMatchObject({
      supplier: { id: s.id, name: "Mama Nkechi Foods" },
      branch: { id: branch.id, name: "Lekki" },
      amount: naira(85_000),
      invoiceNumber: "1042",
      status: "open",
      repeatOf: null,
      plan: { payOn: lagosDay(monday + 4), askBecause: [], leftInWeek: naira(150_000) },
    });
  });

  it("asks for the bill that passes the supplier's week, whatever order they came in", async () => {
    const s = await newSupplier(150_000);
    const late = await newBill({
      supplierId: s.id,
      amount: naira(80_000),
      dueOn: lagosDay(monday + 4),
    });
    expect(late.plan?.askBecause).toEqual([]);
    const early = await newBill({
      supplierId: s.id,
      amount: naira(100_000),
      dueOn: lagosDay(monday),
    });
    const next = await newBill({
      supplierId: s.id,
      amount: naira(150_000),
      dueOn: lagosDay(monday + 7),
    });
    const mine = (await bills()).filter((i) => i.supplier.id === s.id);
    expect(mine.map((i) => [i.id, i.plan?.askBecause])).toEqual([
      [early.id, []],
      [late.id, ["over_week"]],
      [next.id, []],
    ]);
  });

  it("records one bill for a retry, and refuses the key for another bill", async () => {
    const s = await newSupplier(150_000);
    const facts = { supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) };
    const key = randomUUID();
    const [x, y] = await Promise.all([post(facts, key), post(facts, key)]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    const [first, second] = [
      v1.supplierBillItem.parse(await x.json()),
      v1.supplierBillItem.parse(await y.json()),
    ];
    expect(second.id).toBe(first.id);
    const other = await post({ ...facts, amount: naira(5_001) }, key);
    expect((await code(other)).code).toBe("idempotency_key_reused");
    // The same key from someone else is their own.
    expect((await post(facts, key, payer)).status).toBe(201);
  });

  it("needs a key", async () => {
    const res = await call(a.ownerId, "POST", "/v1/supplier-bills", {});
    expect((await code(res)).code).toBe("idempotency_key_required");
  });

  it("refuses an invoice twice, and marks a bill that looks the same", async () => {
    const s = await newSupplier(150_000);
    const facts = { supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) };
    const first = await newBill({ ...facts, invoiceNumber: "INV-7" });
    const twice = await post({ ...facts, amount: naira(9_000), invoiceNumber: "inv-7" });
    expect(twice.status).toBe(409);
    expect((await code(twice)).details).toMatchObject({ billId: first.id });
    const alike = await newBill({ ...facts, dueOn: lagosDay(4) });
    expect(alike.repeatOf).toBe(first.id);
    expect(alike.plan?.askBecause).toContain("may_be_repeat");
  });

  it("corrects a bill in one step, or changes nothing", async () => {
    const s = await newSupplier(150_000);
    const facts = {
      supplierId: s.id,
      amount: naira(5_000),
      dueOn: lagosDay(2),
      invoiceNumber: "88",
    };
    const wrong = await newBill(facts);
    const taken = await newBill({ ...facts, invoiceNumber: "89", amount: naira(7_000) });

    const refused = await post({ ...facts, invoiceNumber: "89", replaces: wrong.id });
    expect(refused.status).toBe(409);
    expect((await bills()).map((i) => i.id)).toEqual(
      expect.arrayContaining([wrong.id, taken.id]) as string[],
    );

    const right = await newBill({ ...facts, amount: naira(50_000), replaces: wrong.id });
    expect(right).toMatchObject({ replaces: wrong.id, invoiceNumber: "88", repeatOf: null });
    const old = (await bills("cancelled")).find((i) => i.id === wrong.id);
    expect(old).toMatchObject({ status: "cancelled", cancelledBy: a.ownerId, plan: null });
    expect((await post({ ...facts, replaces: wrong.id })).status).toBe(409);
  });

  it("cancels once, and gives its week back", async () => {
    const s = await newSupplier(100_000);
    const first = await newBill({
      supplierId: s.id,
      amount: naira(90_000),
      dueOn: lagosDay(monday),
    });
    const second = await newBill({
      supplierId: s.id,
      amount: naira(80_000),
      dueOn: lagosDay(monday + 1),
    });
    expect(second.plan?.askBecause).toEqual(["over_week"]);
    for (let i = 0; i < 2; i += 1) {
      const res = await call(payer, "POST", `/v1/supplier-bills/${first.id}/cancel`);
      expect(v1.supplierBillItem.parse(await res.json()).cancelledBy).toBe(payer);
    }
    expect((await bills()).find((i) => i.id === second.id)?.plan?.askBecause).toEqual([]);
    const missing = await call(payer, "POST", `/v1/supplier-bills/${randomUUID()}/cancel`);
    expect(missing.status).toBe(404);
  });

  it("names the field that is wrong", async () => {
    const s = await newSupplier(150_000);
    const facts = { supplierId: s.id, amount: naira(5_000), dueOn: lagosDay(2) };
    const closed = await newBranch("Surulere");
    await call(a.ownerId, "POST", `/v1/branches/${closed.id}/close`);
    for (const [change, field] of [
      [{ branchId: closed.id }, "branchId"],
      [{ supplierId: randomUUID() }, "supplierId"],
      [{ dueOn: lagosDay(500) }, "dueOn"],
      [{ dueOn: lagosDay(-120) }, "dueOn"],
    ] as const) {
      const res = await post({ ...facts, ...change });
      expect(res.status).toBe(422);
      expect((await code(res)).details).toMatchObject({ field });
    }
    expect((await post({ ...facts, amount: { minor: "1.5", currency: "NGN" } })).status).toBe(400);
    expect((await call(a.ownerId, "GET", "/v1/supplier-bills?status=lost")).status).toBe(400);
  });
});
