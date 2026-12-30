/**
 * Branches, suppliers and bills, for people (ADR 0021, unit 64).
 *
 *   GET  /v1/branches                       everyone but developers
 *   POST /v1/branches                       owners
 *   POST /v1/branches/{id}/close            owners
 *   GET  /v1/suppliers                      everyone but developers
 *   POST /v1/suppliers                      owners; payers suggest one
 *   POST /v1/suppliers/{id}/approve         an owner's yes, up to an amount a week
 *   POST /v1/suppliers/{id}/stop            owners
 *   GET  /v1/supplier-bills?status=         everyone but developers
 *   POST /v1/supplier-bills                 owners and payers, with an Idempotency-Key
 *   POST /v1/supplier-bills/{id}/cancel     owners and payers
 *   POST /v1/supplier-bills/{id}/try-again  owners and payers (unit 65)
 *   GET  /v1/regular-bills                  everyone but developers
 *   POST /v1/regular-bills                  owners and payers, with an Idempotency-Key
 *   POST /v1/regular-bills/{id}/stop        owners and payers
 *   POST /v1/regular-bills/{id}/figure      owners and payers, with an Idempotency-Key
 *
 * Agent keys get 403: an agent never chooses whom the business owes. Nothing
 * here moves money: the supplier agent does, on the worker tick.
 */
import type {
  BillView,
  BranchRecord,
  ConfirmNameProblem,
  RegularView,
  SupplierView,
} from "@ase/application";
import { idempotencyKey, v1 } from "@ase/contracts";
import { InvalidSupplierError } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { sessionTimes } from "./approvals.js";
import { readBody } from "./body.js";

const SEES = "Developers can't see suppliers or bills. Ask an owner for another role.";
const OWNERS = "Only an owner can do this.";
const RECORDS = "Only owners and payers can do this.";
const NO_BRANCH = "There is no such open branch in this workspace.";
const NO_SUPPLIER = "There is no such supplier in this workspace.";
const NO_BILL = "There is no such bill in this workspace.";
const NO_REGULAR = "There is no such regular bill in this workspace.";
const PAYMENT_OUT =
  "This bill's payment is on its way or waiting for an answer. Decline or cancel the payment first, or wait for it to end.";
const STOPPED = "This supplier is stopped. An owner can say yes to it again.";

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));
const naira = (minor: bigint) => ({ minor: minor.toString(), currency: "NGN" as const });

const branchWire = (b: BranchRecord): v1.BranchItem => ({
  id: b.id,
  name: b.name,
  createdAt: iso(b.createdAt),
  closedAt: isoOrNull(b.closedAt),
});

const supplierWire = ({ supplier: s, standing }: SupplierView): v1.SupplierItem => ({
  id: s.id,
  name: s.name,
  payeeId: s.payeeId,
  bankCode: s.bankCode,
  accountLast4: s.accountLast4,
  verifiedName: s.verifiedName,
  standing,
  weeklyAllowance: s.terms === null ? null : naira(s.terms.weeklyAllowanceMinor),
  approvedBy: s.terms?.setBy ?? null,
  approvedAt: isoOrNull(s.terms?.createdAt ?? null),
  addedBy: s.addedBy,
  createdAt: iso(s.createdAt),
  stoppedAt: isoOrNull(s.stoppedAt),
});

const billWire = ({ bill: b, plan, why }: BillView): v1.SupplierBillItem => ({
  id: b.id,
  supplier: { id: b.supplierId, name: b.supplierName },
  branch:
    b.branchId === null || b.branchName === null ? null : { id: b.branchId, name: b.branchName },
  amount: naira(b.amountMinor),
  dueOn: b.dueOn,
  invoiceNumber: b.invoiceNumber,
  status: b.status,
  waitingFor: b.waitingFor,
  payment: b.payment === null ? null : { id: b.payment.intentId, status: b.payment.status },
  why,
  regularId: b.regularId,
  repeatOf: b.repeatOf,
  replaces: b.replacesBillId,
  recordedBy: b.recordedBy,
  createdAt: iso(b.createdAt),
  cancelledBy: b.cancelledBy,
  cancelledAt: isoOrNull(b.cancelledAt),
  closedAt: isoOrNull(b.closedAt),
  plan:
    plan === null
      ? null
      : {
          payOn: plan.payOn,
          askBecause: [...plan.askBecause],
          leftInWeek: naira(plan.leftInWeekMinor),
        },
});

const regularWire = ({ regular: r, nextDue }: RegularView): v1.RegularBillItem => ({
  id: r.id,
  supplier: { id: r.supplierId, name: r.supplierName },
  branch:
    r.branchId === null || r.branchName === null ? null : { id: r.branchId, name: r.branchName },
  amount: r.amountMinor === null ? null : naira(r.amountMinor),
  every: r.every,
  firstDue: r.firstDue,
  nextDue,
  setBy: r.setBy,
  createdAt: iso(r.createdAt),
  stoppedAt: isoOrNull(r.stoppedAt),
});

/** Why the owner's yes to the bank's name was not taken. The same words as repeating payments. */
function nameProblem(c: Context<MemberEnv>, kind: ConfirmNameProblem["kind"]) {
  const field = { field: "confirmPayeeName" };
  switch (kind) {
    case "payee_name_differs":
      return fail(
        c,
        422,
        "validation_failed",
        "That isn't the name the bank gave for this account. Read it again before you confirm.",
        field,
      );
    case "payee_must_wait":
      return fail(
        c,
        422,
        "validation_failed",
        "New bank details for someone you already pay are always held for 24 hours.",
        field,
      );
    case "confirm_fresh_sign_in":
      return fail(
        c,
        401,
        "fresh_sign_in_required",
        "To skip the 24-hour wait you need to have signed in within 15 minutes. Sign in again.",
        { reason: "fresh_sign_in" },
      );
  }
}

/** The Idempotency-Key header, or the refusal to send back. */
function keyOf(c: Context<MemberEnv>, twice: string): { key: string } | { response: Response } {
  const raw = c.req.header("idempotency-key");
  if (raw === undefined) {
    return {
      response: fail(
        c,
        400,
        "idempotency_key_required",
        `Send an Idempotency-Key header so a retry can never ${twice} twice.`,
      ),
    };
  }
  const key = idempotencyKey.safeParse(raw);
  if (key.success) return { key: key.data };
  return {
    response: fail(
      c,
      400,
      "validation_failed",
      "Idempotency-Key must be 1 to 255 printable ASCII characters.",
    ),
  };
}

const freshSignIn = (c: Context<MemberEnv>) =>
  fail(
    c,
    401,
    "fresh_sign_in_required",
    "To allow more than ₦5,000,000 a week you need to have signed in within 15 minutes. Sign in again.",
  );

/** A value the domain refuses is a 422 that names the field. */
async function checked(c: Context<MemberEnv>, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InvalidSupplierError) {
      return fail(c, 422, "validation_failed", error.message, { field: error.field });
    }
    throw error;
  }
}

export function suppliersRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people = memberAuth(deps);
  const noKeys: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      c.header("Cache-Control", "no-store");
      return fail(
        c,
        403,
        "forbidden",
        "Agent keys can't manage suppliers or bills. A person does.",
      );
    }
    return people(c, next);
  };
  for (const path of ["/branches", "/suppliers", "/supplier-bills", "/regular-bills"]) {
    app.use(path, noKeys);
    app.use(`${path}/*`, noKeys);
  }
  const s = deps.suppliers;

  // --- Branches ---

  app.get("/branches", async (c) => {
    const out = await s.branches(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", SEES);
    return c.json<v1.BranchesResponse>({ items: out.branches.map(branchWire) });
  });

  app.post("/branches", async (c) => {
    const body = await readBody(c, v1.createBranchRequest);
    if (!body.ok) return body.response;
    return checked(c, async () => {
      const out = await s.addBranch(c.get("member"), body.value.name);
      switch (out.kind) {
        case "forbidden":
          return fail(c, 403, "forbidden", OWNERS);
        case "name_taken":
          return fail(c, 409, "conflict", "There is already an open branch with this name.");
        case "added":
          return c.json<v1.BranchItem>(branchWire(out.branch), 201);
      }
    });
  });

  app.post("/branches/:id/close", async (c) => {
    const out = await s.closeBranch(c.get("member"), c.req.param("id"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", OWNERS);
    if (out.kind === "not_found") return fail(c, 404, "not_found", NO_BRANCH);
    return c.json<v1.BranchItem>(branchWire(out.branch));
  });

  // --- Suppliers ---

  app.get("/suppliers", async (c) => {
    const out = await s.list(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", SEES);
    return c.json<v1.SuppliersResponse>({ items: out.suppliers.map(supplierWire) });
  });

  app.post("/suppliers", async (c) => {
    const body = await readBody(c, v1.createSupplierRequest);
    if (!body.ok) return body.response;
    const allowance = body.value.weeklyAllowance;
    return checked(c, async () => {
      const out = await s.add(
        c.get("member"),
        {
          payeeId: body.value.payeeId.toLowerCase(),
          weeklyAllowanceMinor: allowance === undefined ? null : BigInt(allowance.minor),
          confirmPayeeName: body.value.confirmPayeeName ?? null,
        },
        await sessionTimes(c, deps),
      );
      switch (out.kind) {
        case "fresh_sign_in":
          return freshSignIn(c);
        case "forbidden":
          return fail(c, 403, "forbidden", RECORDS);
        case "owner_sets_allowance":
          return fail(
            c,
            403,
            "forbidden",
            "Only an owner says how much a supplier may be paid. Suggest it without an amount.",
            { field: "weeklyAllowance" },
          );
        case "payee_name_differs":
        case "payee_must_wait":
        case "confirm_fresh_sign_in":
          return nameProblem(c, out.kind);
        case "payee_not_found":
          return fail(
            c,
            422,
            "validation_failed",
            "Pick a saved bank account payee. Add the payee first if it's new.",
            { field: "payeeId" },
          );
        case "already_supplier":
          return fail(c, 409, "conflict", "This payee is already a supplier.");
        case "saved":
          return c.json<v1.SupplierItem>(supplierWire(out.supplier), 201);
      }
    });
  });

  app.post("/suppliers/:id/approve", async (c) => {
    const body = await readBody(c, v1.approveSupplierRequest);
    if (!body.ok) return body.response;
    return checked(c, async () => {
      const out = await s.approve(
        c.get("member"),
        c.req.param("id"),
        {
          payeeId: body.value.payeeId.toLowerCase(),
          weeklyAllowanceMinor: BigInt(body.value.weeklyAllowance.minor),
          confirmPayeeName: body.value.confirmPayeeName ?? null,
        },
        await sessionTimes(c, deps),
      );
      switch (out.kind) {
        case "fresh_sign_in":
          return freshSignIn(c);
        case "payee_name_differs":
        case "payee_must_wait":
        case "confirm_fresh_sign_in":
          return nameProblem(c, out.kind);
        case "payee_removed":
          return fail(
            c,
            409,
            "conflict",
            "This supplier's payee was removed. Save its bank account again first.",
          );
        case "forbidden":
          return fail(c, 403, "forbidden", OWNERS);
        case "not_found":
          return fail(c, 404, "not_found", NO_SUPPLIER);
        case "account_changed":
          return fail(
            c,
            409,
            "conflict",
            "This supplier's bank details changed. Look at the new account before you say yes.",
          );
        case "saved":
          return c.json<v1.SupplierItem>(supplierWire(out.supplier));
      }
    });
  });

  app.post("/suppliers/:id/stop", async (c) => {
    const out = await s.stop(c.get("member"), c.req.param("id"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", OWNERS);
    if (out.kind === "not_found") return fail(c, 404, "not_found", NO_SUPPLIER);
    return c.json<v1.SupplierItem>(supplierWire(out.supplier));
  });

  // --- Bills ---

  app.get("/supplier-bills", async (c) => {
    const q = v1.supplierBillsQuery.safeParse(c.req.query());
    if (!q.success) {
      return fail(
        c,
        400,
        "validation_failed",
        "The only filter is status: open, paid, declined or cancelled.",
      );
    }
    const out = await s.bills(c.get("member"), q.data.status);
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", SEES);
    return c.json<v1.SupplierBillsResponse>({ items: out.bills.map(billWire) });
  });

  app.post("/supplier-bills", async (c) => {
    const key = keyOf(c, "record a bill");
    if ("response" in key) return key.response;
    const body = await readBody(c, v1.createSupplierBillRequest);
    if (!body.ok) return body.response;
    const b = body.value;
    return checked(c, async () => {
      const out = await s.recordBill(
        c.get("member"),
        key.key,
        {
          supplierId: b.supplierId.toLowerCase(),
          branchId: b.branchId?.toLowerCase() ?? null,
          amountMinor: BigInt(b.amount.minor),
          dueOn: b.dueOn,
          invoiceNumber: b.invoiceNumber ?? null,
        },
        b.replaces?.toLowerCase() ?? null,
      );
      const wrong = (field: string, message: string) =>
        fail(c, 422, "validation_failed", message, { field });
      switch (out.kind) {
        case "forbidden":
          return fail(c, 403, "forbidden", RECORDS);
        case "key_reused":
          return fail(
            c,
            409,
            "idempotency_key_reused",
            "This Idempotency-Key was used for a different bill. Use a new key.",
          );
        case "supplier_not_found":
          return wrong("supplierId", NO_SUPPLIER);
        case "supplier_stopped":
          return fail(c, 409, "conflict", STOPPED);
        case "branch_not_found":
          return wrong("branchId", NO_BRANCH);
        case "payment_out":
          return fail(c, 409, "conflict", PAYMENT_OUT);
        case "nothing_to_correct":
          return fail(c, 409, "conflict", "The bill you are correcting is not open.");
        case "invoice_already_recorded":
          return fail(c, 409, "conflict", "This supplier's invoice is already recorded.", {
            field: "invoiceNumber",
            billId: out.billId,
          });
        case "recorded":
          return c.json<v1.SupplierBillItem>(billWire(out.bill), 201);
        case "replayed":
          return c.json<v1.SupplierBillItem>(billWire(out.bill), 200);
      }
    });
  });

  app.post("/supplier-bills/:id/cancel", async (c) => {
    const out = await s.cancelBill(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", RECORDS);
      case "not_found":
        return fail(c, 404, "not_found", NO_BILL);
      case "payment_out":
        return fail(c, 409, "conflict", PAYMENT_OUT);
      case "closed":
        return fail(c, 409, "conflict", `This bill was already ${out.status}.`);
      case "cancelled":
        return c.json<v1.SupplierBillItem>(billWire(out.bill));
    }
  });

  app.post("/supplier-bills/:id/try-again", async (c) => {
    const out = await s.payAgain(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", RECORDS);
      case "not_found":
        return fail(c, 404, "not_found", NO_BILL);
      case "payment_out":
        return fail(c, 409, "conflict", PAYMENT_OUT);
      case "closed":
        return fail(c, 409, "conflict", `This bill was already ${out.status}.`);
      case "asked":
        return c.json<v1.SupplierBillItem>(billWire(out.bill));
    }
  });

  // --- Regular bills ---

  app.get("/regular-bills", async (c) => {
    const out = await s.regulars(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", SEES);
    return c.json<v1.RegularBillsResponse>({ items: out.regulars.map(regularWire) });
  });

  app.post("/regular-bills", async (c) => {
    const key = keyOf(c, "set up a regular bill");
    if ("response" in key) return key.response;
    const body = await readBody(c, v1.createRegularBillRequest);
    if (!body.ok) return body.response;
    const b = body.value;
    return checked(c, async () => {
      const out = await s.setUpRegular(c.get("member"), key.key, {
        supplierId: b.supplierId.toLowerCase(),
        branchId: b.branchId?.toLowerCase() ?? null,
        amountMinor: b.amount === undefined ? null : BigInt(b.amount.minor),
        every: b.every,
        firstDue: b.firstDue,
      });
      switch (out.kind) {
        case "forbidden":
          return fail(c, 403, "forbidden", RECORDS);
        case "key_reused":
          return fail(
            c,
            409,
            "idempotency_key_reused",
            "This Idempotency-Key was used for a different regular bill. Use a new key.",
          );
        case "supplier_not_found":
          return fail(c, 422, "validation_failed", NO_SUPPLIER, { field: "supplierId" });
        case "supplier_stopped":
          return fail(c, 409, "conflict", STOPPED);
        case "branch_not_found":
          return fail(c, 422, "validation_failed", NO_BRANCH, { field: "branchId" });
        case "set_up":
          return c.json<v1.RegularBillItem>(regularWire(out.regular), 201);
        case "replayed":
          return c.json<v1.RegularBillItem>(regularWire(out.regular), 200);
      }
    });
  });

  app.post("/regular-bills/:id/stop", async (c) => {
    const out = await s.stopRegular(c.get("member"), c.req.param("id"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", RECORDS);
    if (out.kind === "not_found") return fail(c, 404, "not_found", NO_REGULAR);
    return c.json<v1.RegularBillItem>(regularWire(out.regular));
  });

  app.post("/regular-bills/:id/figure", async (c) => {
    const key = keyOf(c, "record a bill");
    if ("response" in key) return key.response;
    const body = await readBody(c, v1.regularFigureRequest);
    if (!body.ok) return body.response;
    const b = body.value;
    return checked(c, async () => {
      const out = await s.regularFigure(c.get("member"), c.req.param("id"), key.key, {
        dueOn: b.dueOn,
        amountMinor: BigInt(b.amount.minor),
        invoiceNumber: b.invoiceNumber ?? null,
      });
      switch (out.kind) {
        case "forbidden":
          return fail(c, 403, "forbidden", RECORDS);
        case "not_found":
          return fail(c, 404, "not_found", NO_REGULAR);
        case "key_reused":
          return fail(
            c,
            409,
            "idempotency_key_reused",
            "This Idempotency-Key was used for a different bill. Use a new key.",
          );
        case "fixed_amount":
          return fail(c, 409, "conflict", "This regular bill always has the same amount.");
        case "other_date":
          return fail(
            c,
            422,
            "validation_failed",
            `The next bill to give an amount for is due ${out.nextDue}.`,
            { field: "dueOn" },
          );
        case "stopped":
          return fail(c, 409, "conflict", "This regular bill, or its supplier, is stopped.");
        case "branch_not_found":
          return fail(c, 409, "conflict", "Its branch is closed. Set it up again for an open one.");
        case "invoice_already_recorded":
          return fail(c, 409, "conflict", "This supplier's invoice is already recorded.", {
            field: "invoiceNumber",
            billId: out.billId,
          });
        case "recorded":
          return c.json<v1.SupplierBillItem>(billWire(out.bill), 201);
        case "replayed":
          return c.json<v1.SupplierBillItem>(billWire(out.bill), 200);
      }
    });
  });

  return app;
}
