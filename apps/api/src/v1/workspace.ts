/**
 * The person's workspace (ADR 0018, 4.2): who they are, the workspace,
 * onboarding, pausing the agent, and the activity log. The role checks are
 * in the use cases; these routes only read the request and word the answer.
 */
import type { PauseState, WorkspaceView } from "@ase/application";
import { v1, type ErrorCode } from "@ase/contracts";
import { Hono } from "hono";
import { memberAuth, personAuth, type MemberEnv, type PersonEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const SEQ = /^[1-9][0-9]{0,17}$/;

const pauseWire = (p: PauseState) => ({
  paused: p.paused,
  until: iso(p.until),
  since: iso(p.since),
});

function workspaceWire(v: WorkspaceView): v1.WorkspaceResponse {
  return {
    id: v.info.id,
    name: v.info.name,
    audience: v.info.audience,
    mode: v.info.mode,
    onboardedAt: iso(v.info.onboardedAt),
    audienceChangeable: !v.info.hasSettledLive,
    pause: pauseWire(v.pause),
  };
}

const OWNER_ONLY: [ErrorCode, string] = ["forbidden", "Only an owner can do this."];
const AUDIENCE_FIXED: [ErrorCode, string] = [
  "conflict",
  "Who the workspace is for can't change after its first live payment has settled.",
];

/** GET /v1/me: any signed-in person, member or not, with no workspace header. */
export function meRoutes(deps: ApiDeps): Hono<PersonEnv> {
  const app = new Hono<PersonEnv>();
  app.use("/me", personAuth(deps));
  app.get("/me", async (c) => {
    const identity = c.get("identity");
    const me = await deps.workspace.me(identity.userId);
    return c.json<v1.MeV1Response>({
      userId: me.userId,
      email: me.profile?.email ?? identity.email,
      workspaces: me.memberships.map((m) => ({
        workspaceId: m.workspaceId,
        workspaceName: m.workspaceName,
        role: m.role,
        approvalLimit:
          m.approvalLimitMinor === null
            ? null
            : { minor: m.approvalLimitMinor.toString(), currency: "NGN" as const },
      })),
    });
  });
  return app;
}

/** /v1/workspace and /v1/activity: a member of the named workspace. */
export function workspaceRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  // Only these paths: the router is mounted at /v1, beside other routes.
  app.use("/workspace", memberAuth(deps));
  app.use("/workspace/*", memberAuth(deps));
  app.use("/activity", memberAuth(deps));

  app.get("/workspace", async (c) =>
    c.json<v1.WorkspaceResponse>(workspaceWire(await deps.workspace.get(c.get("member")))),
  );

  app.patch("/workspace", async (c) => {
    const body = await readBody(c, v1.patchWorkspaceRequest);
    if (!body.ok) return body.response;
    const out = await deps.workspace.update(c.get("member"), body.value);
    switch (out.kind) {
      case "updated":
        return c.json<v1.WorkspaceResponse>(workspaceWire(out.view));
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "audience_fixed":
        return fail(c, 409, ...AUDIENCE_FIXED);
    }
  });

  app.post("/workspace/onboarding", async (c) => {
    const body = await readBody(c, v1.onboardingRequest);
    if (!body.ok) return body.response;
    const out = await deps.workspace.onboard(c.get("member"), body.value);
    switch (out.kind) {
      case "onboarded":
        return c.json<v1.OnboardingResponse>({
          ...workspaceWire(out.view),
          limitsApplied: out.limitsApplied,
        });
      case "invalid":
        return fail(c, 400, "validation_failed", `${out.field} ${out.reason}.`, {
          field: out.field,
        });
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "already_onboarded":
        return fail(c, 409, "conflict", "This workspace is already set up.");
      case "audience_fixed":
        return fail(c, 409, ...AUDIENCE_FIXED);
    }
  });

  app.post("/workspace/sandbox/refill", async (c) => {
    const out = await deps.workspace.refill(c.get("member"));
    switch (out.kind) {
      case "refilled":
        return c.json<v1.RefillSandboxResponse>({
          added: out.added === null ? null : { minor: out.added.minor.toString(), currency: "NGN" },
          balance: { minor: out.balance.minor.toString(), currency: "NGN" },
        });
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_sandbox":
        return fail(c, 409, "conflict", "Only a sandbox can be refilled.");
    }
  });

  app.post("/workspace/pause", async (c) => {
    const body = await readBody(c, v1.pauseRequest);
    if (!body.ok) return body.response;
    const out = await deps.workspace.pause(c.get("member"), body.value.for);
    if (out.kind === "forbidden") return fail(c, 403, ...OWNER_ONLY);
    if (out.kind !== "paused") throw new Error(`unexpected pause outcome ${out.kind}`);
    return c.json(pauseWire(out.pause));
  });

  app.post("/workspace/resume", async (c) => {
    const out = await deps.workspace.resume(c.get("member"));
    switch (out.kind) {
      case "resumed":
        return c.json(pauseWire(out.pause));
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_paused":
        return fail(c, 409, "conflict", "The agent is not paused.");
      case "paused":
        throw new Error("unexpected resume outcome");
    }
  });

  app.get("/activity", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    if (!q.success || (q.data.before !== undefined && !SEQ.test(q.data.before))) {
      return fail(c, 400, "validation_failed", "before must be an activity seq; limit 1 to 50.");
    }
    const before = q.data.before === undefined ? null : BigInt(q.data.before);
    const out = await deps.workspace.activity(c.get("member"), before, q.data.limit);
    if (out.kind === "forbidden") {
      return fail(
        c,
        403,
        "forbidden",
        "Only owners and finance viewers can read the activity log.",
      );
    }
    return c.json<v1.ActivityResponse>({
      items: out.items.map((i) => ({
        seq: i.seq.toString(),
        at: new Date(i.at).toISOString(),
        actor: i.actor,
        actorName: i.actorName,
        kind: i.kind,
        summary: i.summary,
        targetId: i.targetId,
      })),
      next: out.next === null ? null : out.next.toString(),
    });
  });

  return app;
}
