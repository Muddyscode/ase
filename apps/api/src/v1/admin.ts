/**
 * /v1/admin (ADR 0015): the operator's console. Every route needs a sign-in
 * and an operator row; the database checks the operator again. Anyone else
 * gets 403 and learns nothing else.
 */
import type { AdminRefusal } from "@ase/application";
import {
  adminLimitBody,
  adminRejectBody,
  adminSettingsBody,
  type AdminOverviewResponse,
  type AdminRequestsResponse,
  type AdminSandboxesResponse,
} from "@ase/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { personAuth, type PersonEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const MAX_BODY = 4096;
const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** A refusal in the one error shape. */
function refused(c: Context<PersonEnv>, out: AdminRefusal) {
  switch (out.reason) {
    case "not_operator":
      return fail(c, 403, "forbidden", "Only an Àṣẹ operator can use the admin console.");
    case "not_found":
      return fail(c, 404, "not_found", "Nothing by that id.");
    case "invalid":
      return fail(c, 400, "validation_failed", out.message);
    case "conflict":
      return fail(c, 409, "conflict", out.message);
  }
}

export function adminRoutes(deps: ApiDeps): Hono<PersonEnv> {
  const app = new Hono<PersonEnv>();
  const admin = deps.platform.admin;
  app.use("*", personAuth(deps));
  app.use(
    "*",
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) =>
        fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY} bytes.`),
    }),
  );
  const me = (c: Context<PersonEnv>) => c.get("identity").userId;
  const body = async (c: Context<PersonEnv>): Promise<unknown> =>
    c.req.json().catch(() => undefined);

  app.get("/overview", async (c) => {
    const out = await admin.overview(me(c));
    if (!out.ok) return refused(c, out);
    return c.json<AdminOverviewResponse>(out.value);
  });

  app.get("/requests", async (c) => {
    const status = c.req.query("status") ?? "pending";
    if (status !== "pending" && status !== "approved" && status !== "rejected") {
      return fail(c, 400, "validation_failed", "status is pending, approved or rejected.");
    }
    const out = await admin.requests(me(c), status);
    if (!out.ok) return refused(c, out);
    return c.json<AdminRequestsResponse>({
      items: out.value.map((r) => ({
        ...r,
        createdAt: iso(r.createdAt),
        decidedAt: isoOrNull(r.decidedAt),
      })),
    });
  });

  app.post("/requests/:id/approve", async (c) => {
    const out = await admin.approve(me(c), c.req.param("id"));
    if (!out.ok) return refused(c, out);
    return c.json(out.value, out.value.created ? 201 : 200);
  });

  app.post("/requests/:id/reject", async (c) => {
    const parsed = adminRejectBody.safeParse((await body(c)) ?? {});
    if (!parsed.success) return fail(c, 400, "validation_failed", "Send an optional note.");
    const out = await admin.reject(me(c), c.req.param("id"), parsed.data.note ?? null);
    if (!out.ok) return refused(c, out);
    return c.json({ ok: true as const });
  });

  app.get("/sandboxes", async (c) => {
    const out = await admin.sandboxes(me(c));
    if (!out.ok) return refused(c, out);
    return c.json<AdminSandboxesResponse>({
      items: out.value.map((s) => ({
        ...s,
        createdAt: iso(s.createdAt),
        lastActivityAt: isoOrNull(s.lastActivityAt),
      })),
    });
  });

  for (const action of ["pause", "resume", "remove"] as const) {
    app.post(`/sandboxes/:id/${action}`, async (c) => {
      const out = await admin.sandbox(me(c), c.req.param("id"), action, null);
      if (!out.ok) return refused(c, out);
      return c.json({ ok: true as const });
    });
  }

  app.post("/sandboxes/:id/limit", async (c) => {
    const parsed = adminLimitBody.safeParse(await body(c));
    if (!parsed.success) return fail(c, 400, "validation_failed", "Send { limit: 1 to 500 }.");
    const out = await admin.sandbox(me(c), c.req.param("id"), "limit", parsed.data.limit);
    if (!out.ok) return refused(c, out);
    return c.json({ ok: true as const });
  });

  app.post("/settings", async (c) => {
    const parsed = adminSettingsBody.safeParse(await body(c));
    if (!parsed.success) {
      return fail(c, 400, "validation_failed", "Send limitMicroUsd and/or checksEnabled.");
    }
    const out = await admin.settings(me(c), {
      limitMicroUsd: parsed.data.limitMicroUsd ?? null,
      checksEnabled: parsed.data.checksEnabled ?? null,
    });
    if (!out.ok) return refused(c, out);
    return c.json(out.value);
  });

  return app;
}
