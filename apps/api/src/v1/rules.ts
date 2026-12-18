/**
 * The approval ladder and mandates (ADR 0018, 4.4). The role checks are in
 * the use cases; these routes only read the request and word the answer.
 */
import type { MandateRecord } from "@ase/application";
import type { ApprovalLadder } from "@ase/domain";
import { v1, type ErrorCode } from "@ase/contracts";
import { Hono } from "hono";
import { memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const iso = (ms: number) => new Date(ms).toISOString();
const wireMoney = (m: { minor: bigint; currency: string }) => ({
  minor: m.minor.toString(),
  currency: m.currency as "NGN" | "USD",
});

const ladderWire = (l: ApprovalLadder): v1.Ladder => ({
  version: l.version,
  singleApproverMax: { minor: l.singleApproverMax.minor.toString(), currency: "NGN" },
  nightStarts: l.nightStarts,
  nightEnds: l.nightEnds,
  timezone: l.timezone,
  bankChangeHoldHours: l.bankChangeHoldHours,
  createdAt: iso(l.createdAt),
});

const mandateWire = (r: MandateRecord) => ({
  id: r.mandate.id,
  version: r.mandate.version,
  purpose: r.mandate.purpose,
  period: r.mandate.period,
  budget: wireMoney(r.mandate.periodBudget),
  singleCap: wireMoney(r.mandate.singlePaymentCap),
  approvalThreshold: wireMoney(r.mandate.approvalThreshold),
  maxRequestsPerHour: r.mandate.maxRequestsPerHour,
  allowNight: r.allowNight,
  activeFrom: iso(r.mandate.activeFrom),
  createdAt: iso(r.createdAt),
});

const OWNER_ONLY: [ErrorCode, string] = ["forbidden", "Only an owner can change the rules."];
const NO_MANDATE: [ErrorCode, string] = ["not_found", "No such mandate in this workspace."];

/** /v1/ladder and /v1/mandates: a member of the named workspace. */
export function rulesRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  app.use("/ladder", memberAuth(deps));
  app.use("/mandates", memberAuth(deps));
  app.use("/mandates/*", memberAuth(deps));

  app.get("/ladder", async (c) => c.json(ladderWire(await deps.rules.ladder(c.get("member")))));

  app.put("/ladder", async (c) => {
    const body = await readBody(c, v1.putLadderRequest);
    if (!body.ok) return body.response;
    const out = await deps.rules.putLadder(c.get("member"), {
      singleApproverMaxMinor: BigInt(body.value.singleApproverMax.minor),
      timezone: body.value.timezone,
      bankChangeHoldHours: body.value.bankChangeHoldHours,
    });
    switch (out.kind) {
      case "saved":
        return c.json(ladderWire(out.ladder));
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "invalid":
        return fail(c, 422, "validation_failed", out.reason, { field: out.field });
    }
  });

  app.get("/mandates", async (c) => {
    const out = await deps.rules.mandates(c.get("member"));
    if (out.kind === "forbidden") {
      return fail(c, 403, "forbidden", "Developers can't see mandates.");
    }
    return c.json<v1.MandatesResponse>({
      items: out.items.map((a) => ({
        agentId: a.agentId,
        agentName: a.agentName,
        current: mandateWire(a.versions[0]!),
        versions: a.versions.map(mandateWire),
      })),
    });
  });

  app.put("/mandates/:id", async (c) => {
    const body = await readBody(c, v1.putMandateRequest);
    if (!body.ok) return body.response;
    const b = body.value;
    const out = await deps.rules.putMandate(c.get("member"), c.req.param("id"), {
      purpose: b.purpose,
      period: b.period,
      currency: b.budget.currency,
      budgetMinor: BigInt(b.budget.minor),
      singleCapMinor: BigInt(b.singleCap.minor),
      approvalThresholdMinor: BigInt(b.approvalThreshold.minor),
      maxRequestsPerHour: b.maxRequestsPerHour,
      allowNight: b.allowNight,
    });
    switch (out.kind) {
      case "saved":
        return c.json(mandateWire(out.record));
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_found":
        return fail(c, 404, ...NO_MANDATE);
      case "stale":
        return fail(
          c,
          409,
          "conflict",
          "Someone changed this mandate since you opened it. Reload and try again.",
          { newestVersion: out.newestVersion },
        );
      case "revoked":
        return fail(c, 409, "conflict", "This mandate is revoked. Set up a new one instead.");
      case "invalid":
        return fail(c, 422, "validation_failed", out.reason, { field: out.field });
    }
  });

  return app;
}
