/**
 * Plan and invoices (ADR 0018, 4.8): the plan for this workspace's
 * audience, its monthly invoices and one invoice. Owners and finance
 * viewers only (rule 5). There is no way to pay an invoice here until
 * Bachs is checked (rule 38). An agent key has no billing: it gets 403.
 */
import type { InvoiceRecord } from "@ase/application";
import { v1 } from "@ase/contracts";
import { Hono, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

/** The cursor is the last invoice's period, the first of a month. */
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])-01$/;
const OWNERS_ONLY = "Only owners and finance viewers see the plan and invoices.";

const money = (minor: bigint) => ({ minor: minor.toString(), currency: "NGN" as const });
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export const invoiceWire = (i: InvoiceRecord): v1.InvoiceItem => ({
  id: i.id,
  period: i.period,
  audience: i.audience,
  monthlyPrice: money(i.monthlyPriceMinor),
  perPaymentFee: money(i.perPaymentFeeMinor),
  settledPayments: i.settledPayments,
  fees: money(i.feesMinor),
  total: money(i.totalMinor),
  status: i.status,
  issuedAt: iso(i.issuedAt),
  paidAt: iso(i.paidAt),
});

export function billingRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      return fail(c, 403, "forbidden", "Billing is for people. An agent key has none.");
    }
    return memberAuth(deps)(c, next);
  };
  for (const path of ["/plan", "/invoices", "/invoices/*"]) app.use(path, people);

  app.get("/plan", async (c) => {
    const out = await deps.billing.plan(c.get("member"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", OWNERS_ONLY);
      case "no_audience":
        return fail(
          c,
          409,
          "conflict",
          "Say who this workspace is for first (household, founder or business).",
        );
      case "plan":
        return c.json<v1.PlanResponse>({
          audience: out.plan.audience,
          monthlyPrice: money(out.plan.monthlyPriceMinor),
          perPaymentFee: money(out.plan.perPaymentFeeMinor),
        });
    }
  });

  app.get("/invoices", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    if (!q.success || (q.data.before !== undefined && !PERIOD.test(q.data.before))) {
      return fail(
        c,
        400,
        "validation_failed",
        "Use before (a month, YYYY-MM-01) and limit 1 to 50.",
      );
    }
    const out = await deps.billing.invoices(c.get("member"), q.data.before ?? null, q.data.limit);
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", OWNERS_ONLY);
    return c.json<v1.InvoicesResponse>({ items: out.items.map(invoiceWire), next: out.next });
  });

  app.get("/invoices/:id", async (c) => {
    const out = await deps.billing.invoice(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", OWNERS_ONLY);
      case "not_found":
        return fail(c, 404, "not_found", "No such invoice in this workspace.");
      case "invoice":
        return c.json<v1.InvoiceItem>(invoiceWire(out.invoice));
    }
  });

  return app;
}
