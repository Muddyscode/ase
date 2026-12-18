/**
 * GET /v1/budget and GET /v1/payees: what an agent may know before it asks
 * (ADR 0012, 2.6). Read at the time of the request, never cached.
 */
import type { AgentPayeesResponse, BudgetResponse } from "@ase/contracts";
import type { Money } from "@ase/domain";
import { Hono, type MiddlewareHandler } from "hono";
import { agentAuth, bearsAgentKey, requireScope, type AgentEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const iso = (ms: number): string => new Date(ms).toISOString();
const money = (m: Money) => ({ minor: m.minor.toString(), currency: m.currency });

export function agentRoutes(deps: ApiDeps): Hono<AgentEnv> {
  const app = new Hono<AgentEnv>();
  // Only these two paths: the router is mounted at /v1, beside other routes.
  app.use("/budget", agentAuth(deps), requireScope("payments:create"));
  // GET /v1/payees answers agents (4.1) and people (4.5). A request without
  // an agent key, and every other method, goes on to the people's route.
  const agentOnly = agentAuth(deps);
  const paying = requireScope("payments:create");
  const forAgents: MiddlewareHandler<AgentEnv> = async (c, next) => {
    if (c.req.method !== "GET" || !bearsAgentKey(c.req.header("authorization"))) return next();
    // Called by hand, so a refusal is set on the context as compose would.
    return agentOnly(c, async () => {
      const refused = await paying(c, next);
      if (refused instanceof Response) c.res = refused;
    });
  };
  app.use("/payees", forAgents);
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/budget", async (c) => {
    // One rule set per currency (unit 34): `?currency=` picks one. An agent
    // with one rule set may leave it out.
    const asked = c.req.query("currency");
    if (asked !== undefined && asked !== "NGN" && asked !== "USD") {
      return fail(c, 400, "validation_failed", "currency is NGN or USD.", { field: "currency" });
    }
    const outcome = await deps.getBudget(c.get("agent"), asked);
    if (outcome.kind === "none") {
      return fail(c, 404, "not_found", "This agent has no mandate in that currency.");
    }
    if (outcome.kind === "currency_required") {
      return fail(
        c,
        400,
        "validation_failed",
        `This agent has a rule set in ${outcome.currencies.join(" and ")}. Add ?currency= with one of them.`,
        { field: "currency", currencies: outcome.currencies },
      );
    }
    const b = outcome.view;
    return c.json<BudgetResponse>({
      mandateVersion: b.mandateVersion,
      active: b.active,
      period: b.period,
      periodStart: iso(b.window.start),
      periodEnd: iso(b.window.end),
      budget: money(b.budget),
      committed: money(b.committed),
      awaitingApproval: money(b.awaitingApproval),
      remaining: money(b.remaining),
      singlePaymentCap: money(b.singlePaymentCap),
      approvalThreshold: money(b.approvalThreshold),
    });
  });

  app.get("/payees", async (c, next) => {
    if (!bearsAgentKey(c.req.header("authorization"))) return next();
    const payees = await deps.listPayees(c.get("agent"));
    return c.json<AgentPayeesResponse>({
      payees: payees.map((p) => ({
        id: p.id,
        kind: p.kind,
        rail: p.rail,
        label: p.label,
        tags: [...p.tags],
        institution: p.institution,
        last4: p.last4,
        usableNow: p.usableNow,
        activeFrom: iso(p.activeFrom),
      })),
    });
  });

  return app;
}
