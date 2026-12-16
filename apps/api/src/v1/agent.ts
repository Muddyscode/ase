/**
 * GET /v1/budget and GET /v1/payees: what an agent may know before it asks
 * (ADR 0012, 2.6). Read at the time of the request, never cached.
 */
import type { AgentPayeesResponse, BudgetResponse } from "@ase/contracts";
import type { Money } from "@ase/domain";
import { Hono } from "hono";
import { agentAuth, requireScope, type AgentEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const iso = (ms: number): string => new Date(ms).toISOString();
const money = (m: Money) => ({ minor: m.minor.toString(), currency: m.currency });

export function agentRoutes(deps: ApiDeps): Hono<AgentEnv> {
  const app = new Hono<AgentEnv>();
  // Only these two paths: the router is mounted at /v1, beside other routes.
  app.use("/budget", agentAuth(deps), requireScope("payments:create"));
  app.use("/payees", agentAuth(deps), requireScope("payments:create"));
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/budget", async (c) => {
    const b = await deps.getBudget(c.get("agent"));
    if (b === null) return fail(c, 404, "not_found", "This agent has no mandate.");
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

  app.get("/payees", async (c) => {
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
