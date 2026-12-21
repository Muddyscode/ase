/**
 * Typed balances for runway (unit 45, migration 0041): the newest balance in
 * each currency with what it lasts at the recent pace, and typing a new one.
 * Every role that sees money can do both; developers get 403, and so does an
 * agent key, since a balance is a person's word.
 */
import type { BalanceView } from "@ase/application";
import { v1 } from "@ase/contracts";
import { Hono, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const NOT_FOR_DEVELOPERS = "Developers can't read balances. Ask an owner for another role.";

export const balanceWire = (b: BalanceView): v1.BalanceItem => ({
  balance: { minor: b.amountMinor.toString(), currency: b.currency },
  typedBy: { userId: b.typedBy, name: b.typedByName },
  typedAt: new Date(b.typedAt).toISOString(),
  stale: b.stale,
  runway: {
    monthly: { minor: b.runway.monthlyMinor.toString(), currency: b.currency },
    basisDays: b.runway.basisDays,
    months: b.runway.months,
  },
});

export function balancesRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      return fail(c, 403, "forbidden", "Balances are typed by people. An agent key can't.");
    }
    return memberAuth(deps)(c, next);
  };
  app.use("/balances", people);

  app.get("/balances", async (c) => {
    const out = await deps.balances.list(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
    return c.json<v1.BalancesResponse>({ items: out.items.map(balanceWire) });
  });

  app.post("/balances", async (c) => {
    const body = await readBody(c, v1.typeBalanceRequest);
    if (!body.ok) return body.response;
    const out = await deps.balances.type(
      c.get("member"),
      body.value.currency,
      BigInt(body.value.amountMinor),
    );
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", NOT_FOR_DEVELOPERS);
      case "out_of_range":
        return fail(c, 422, "validation_failed", "A balance is 0 up to 10 trillion.");
      case "typed":
        return c.json<v1.BalanceItem>(balanceWire(out.balance), 201);
    }
  });

  return app;
}
