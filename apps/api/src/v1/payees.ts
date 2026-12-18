/**
 * Payees, for people (ADR 0018, 4.5): owners and payers list bank account
 * payees, add one and change its bank details. The full account number goes
 * in but never comes back out (ADR 0004, A10). A change starts the ladder's
 * hold (ADR 0016 rule 13).
 *
 * GET /v1/payees with an agent key is the agent's own route (agent.ts).
 * Adding payees is never a key scope (rule 41), so a key gets 403 here.
 */
import type { PayeeView, SavePayeeOutcome, ChangePayeeOutcome } from "@ase/application";
import { v1 } from "@ase/contracts";
import { PayeeId } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PEOPLE_ONLY = "Only owners and payers manage payees. Ask an owner for another role.";

const iso = (ms: number) => new Date(ms).toISOString();

export const payeeWire = (v: PayeeView): v1.PayeeItem => ({
  id: v.payee.id,
  name: v.payee.label,
  bankCode: v.payee.bankCode,
  accountLast4: v.payee.accountLast4,
  verifiedName: v.payee.verifiedName,
  activeFrom: iso(v.payee.activeFrom),
  holdUntil: v.holdUntil === null ? null : iso(v.holdUntil),
  replaces: v.payee.replacesPayeeId,
  createdAt: iso(v.payee.createdAt),
});

function answer(c: Context<MemberEnv>, out: SavePayeeOutcome | ChangePayeeOutcome, ok: 200 | 201) {
  switch (out.kind) {
    case "saved":
      return c.json(payeeWire(out.payee), ok);
    case "forbidden":
      return fail(c, 403, "forbidden", PEOPLE_ONLY);
    case "invalid":
      return fail(c, 422, "validation_failed", out.reason, { field: out.field });
    case "no_such_account":
      return fail(
        c,
        422,
        "validation_failed",
        "The bank found no account with that number. Check the bank and the number.",
        { field: "accountNumber" },
      );
    case "name_check_unavailable":
      return fail(
        c,
        503,
        "unavailable",
        "The bank's name check didn't answer, so nothing was saved. Try again in a minute.",
      );
    case "duplicate":
      return fail(c, 409, "conflict", "Another payee already has this bank account.");
    case "not_found":
      return fail(c, 404, "not_found", "There is no such payee in this workspace.");
    case "replaced":
      return fail(
        c,
        409,
        "conflict",
        "These bank details were already replaced. Change the newer payee instead.",
      );
    case "name_only":
      return fail(
        c,
        422,
        "validation_failed",
        "A payee's name changes only with new bank details. Payees are never edited.",
        { field: "name" },
      );
    case "same_details":
      return fail(c, 422, "validation_failed", "These are the payee's current bank details.", {
        field: "accountNumber",
      });
  }
}

export function payeesRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people = memberAuth(deps);
  const noKeys: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      c.header("Cache-Control", "no-store");
      return fail(c, 403, "forbidden", "Agent keys can't add or change payees. A person does it.");
    }
    return people(c, next);
  };
  app.use("/payees", noKeys);
  app.use("/payees/*", noKeys);

  app.get("/payees", async (c) => {
    const out = await deps.payees.list(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", PEOPLE_ONLY);
    return c.json<v1.PayeesResponse>({ items: out.payees.map(payeeWire) });
  });

  app.post("/payees", async (c) => {
    const body = await readBody(c, v1.createPayeeRequest);
    if (!body.ok) return body.response;
    return answer(c, await deps.payees.add(c.get("member"), body.value), 201);
  });

  app.patch("/payees/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id))
      return fail(c, 404, "not_found", "There is no such payee in this workspace.");
    const body = await readBody(c, v1.patchPayeeRequest);
    if (!body.ok) return body.response;
    return answer(
      c,
      await deps.payees.change(c.get("member"), PayeeId(id.toLowerCase()), body.value),
      200,
    );
  });

  return app;
}
