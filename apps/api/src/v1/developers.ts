/**
 * Developers (ADR 0018, 4.9; ADR 0016 rules 39 to 42): keys, key requests
 * and the public Developers page form.
 *
 * Owners and developers list keys and ask for one; a developer sees and
 * asks for sandbox only. You approve a request in the console. Then an
 * owner or developer makes the key here and sees it once (rule 42); the
 * console never sees a key (unit 26). Only owners rotate or revoke. Agent
 * keys get 403 on all of it. The public form needs no sign-in and is
 * limited per address and hour.
 */
import type { AgentView, KeyRecord, KeyRequestRecord, NewKeyOutcome } from "@ase/application";
import { v1 } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { createHash } from "node:crypto";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";
import { sameSecret } from "../same-secret.js";

const CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const KEYS_ONLY = "Only owners and developers work with keys.";
const OWNERS_ONLY = "Only owners rotate or revoke keys.";

const money = (minor: bigint | null) =>
  minor === null ? null : { minor: minor.toString(), currency: "NGN" as const };
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const STATUS = { pending: "waiting", approved: "approved", rejected: "rejected" } as const;

export const keyWire = (k: KeyRecord): v1.KeyItem => ({
  id: k.id,
  prefix: k.prefix,
  agentId: k.agentId,
  agentName: k.agentName,
  environment: k.environment,
  scopes: [...k.scopes],
  limitPerPayment: money(k.limits.perPaymentMinor),
  limitPerDay: money(k.limits.perDayMinor),
  limitRequestsPerMinute: k.limits.requestsPerMinute,
  createdAt: new Date(k.createdAt).toISOString(),
  lastUsedAt: iso(k.lastUsedAt),
  revokedAt: iso(k.revokedAt),
});

export const agentWire = (a: AgentView): v1.AgentItem => ({
  id: a.agent.id,
  name: a.agent.name,
  status: a.agent.status,
  activeKeys: a.activeKeys,
  lastUsedAt: iso(a.lastUsedAt),
  createdAt: new Date(a.agent.createdAt).toISOString(),
});

export const keyRequestWire = (r: KeyRequestRecord): v1.KeyRequestItem => ({
  id: r.id,
  purpose: r.purpose,
  environment: r.environment,
  scopes: [...r.scopes],
  status: STATUS[r.status],
  source: r.source,
  createdAt: new Date(r.createdAt).toISOString(),
  decidedAt: iso(r.decidedAt),
  decisionNote: r.decisionNote,
  keyId: r.keyId,
});

/** Headers the Àṣẹ website sends when it asks on a visitor's behalf (unit 51). */
export const SITE_KEY_HEADER = "x-ase-site-key";
export const VISITOR_HEADER = "x-ase-visitor";
/** An IPv4 or IPv6 address, loosely: digits, hex letters, dots and colons. */
const ADDRESS = /^[0-9a-fA-F.:]{2,45}$/;

/**
 * The caller's address, hashed. On Vercel, x-forwarded-for starts with the
 * address Vercel saw, not one the caller wrote (assumption, unit 26). The
 * website's server calls from Vercel's own addresses, so it names the
 * visitor in x-ase-visitor; that is believed only with the shared site key,
 * or every visitor to the website would share one limit (unit 51).
 */
const addressHash = (c: Context, siteKey: string | null): string => {
  let address: string | null = null;
  const given = c.req.header(SITE_KEY_HEADER);
  if (
    siteKey !== null &&
    siteKey.length >= 32 &&
    given !== undefined &&
    sameSecret(given, siteKey)
  ) {
    const visitor = c.req.header(VISITOR_HEADER)?.trim() ?? "";
    if (ADDRESS.test(visitor)) address = `site:${visitor}`;
  }
  if (address === null) {
    const first = (c.req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
    address = first !== "" ? first : (c.req.header("x-real-ip") ?? "unknown");
  }
  return createHash("sha256").update(address, "utf8").digest("hex");
};

function answerNewKey(c: Context<MemberEnv>, out: NewKeyOutcome, forbidden: string) {
  switch (out.kind) {
    case "forbidden":
      return fail(c, 403, "forbidden", forbidden);
    case "not_found":
      return fail(c, 404, "not_found", "No such key or key request in this workspace.");
    case "not_approved":
      return fail(c, 409, "conflict", "This request isn't approved, so it can't make a key.");
    case "already_made":
      return fail(c, 409, "conflict", "This request already made its key. Rotate that key.");
    case "revoked":
      return fail(c, 409, "conflict", "This key is revoked, so it can't be rotated.");
    case "no_agent":
      return fail(c, 400, "validation_failed", "Pick one of this workspace's agents.", {
        field: "agentId",
      });
    case "made":
      // Shown once: never cached, never shown again.
      c.header("Cache-Control", "no-store");
      return c.json<v1.NewKeyResponse>({ key: keyWire(out.key), secret: out.secret }, 201);
  }
}

export function developersRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();

  // Mounted at /v1 beside other routers, so only these paths.
  const people: MiddlewareHandler<MemberEnv> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (bearsAgentKey(c.req.header("authorization"))) {
      return fail(c, 403, "forbidden", "Keys are managed by people. An agent key can't.");
    }
    return memberAuth(deps)(c, next);
  };
  for (const path of [
    "/keys",
    "/keys/*",
    "/key-requests",
    "/key-requests/*",
    "/agents",
    "/agents/*",
  ]) {
    app.use(path, people);
  }

  app.get("/keys", async (c) => {
    const out = await deps.developers.keys(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", KEYS_ONLY);
    return c.json<v1.KeysResponse>({ items: out.keys.map(keyWire) });
  });

  app.get("/agents", async (c) => {
    const out = await deps.developers.agents(c.get("member"));
    if (out.kind === "forbidden") {
      return fail(c, 403, "forbidden", "Developers see agents through their keys.");
    }
    return c.json<v1.AgentsResponse>({ items: out.agents.map(agentWire) });
  });

  app.post("/agents/:id/disconnect", async (c) => {
    const out = await deps.developers.disconnect(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", "Only owners disconnect an agent.");
      case "not_found":
        return fail(c, 404, "not_found", "No such agent in this workspace.");
      case "disconnected":
        return c.json<v1.AgentItem>(agentWire(out.agent));
    }
  });

  app.post("/keys/:id/rotate", async (c) =>
    answerNewKey(c, await deps.developers.rotate(c.get("member"), c.req.param("id")), OWNERS_ONLY),
  );

  app.post("/keys/:id/revoke", async (c) => {
    const out = await deps.developers.revoke(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return fail(c, 403, "forbidden", OWNERS_ONLY);
      case "not_found":
        return fail(c, 404, "not_found", "No such key in this workspace.");
      case "revoked":
        return c.json<v1.KeyItem>(keyWire(out.key));
    }
  });

  app.post("/key-requests", async (c) => {
    const body = await readBody(c, v1.keyRequestBody);
    if (!body.ok) return body.response;
    const out = await deps.developers.ask(c.get("member"), body.value);
    if (out.kind === "forbidden") {
      return fail(c, 403, "forbidden", "Owners ask for any key; developers for sandbox keys.");
    }
    if (out.kind === "wrong_environment") {
      return fail(
        c,
        409,
        "conflict",
        `This is a ${out.workspace} workspace, so it holds ${out.workspace} keys only.`,
      );
    }
    return c.json<v1.KeyRequestItem>(keyRequestWire(out.request), 201);
  });

  app.get("/key-requests", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    const cursor = q.success && q.data.before !== undefined ? CURSOR.exec(q.data.before) : null;
    if (!q.success || (q.data.before !== undefined && cursor === null)) {
      return fail(c, 400, "validation_failed", "Use before (a cursor) and limit 1 to 50.");
    }
    const out = await deps.developers.requests(
      c.get("member"),
      cursor === null
        ? null
        : { createdAt: instant(Number(cursor[1])), id: (cursor[2] as string).toLowerCase() },
      q.data.limit,
    );
    if (out.kind === "forbidden") return fail(c, 403, "forbidden", KEYS_ONLY);
    return c.json<v1.KeyRequestsResponse>({
      items: out.items.map(keyRequestWire),
      next: out.next === null ? null : `${out.next.createdAt}_${out.next.id}`,
    });
  });

  app.post("/key-requests/:id/key", async (c) => {
    const body = await readBody(c, v1.newKeyBody);
    if (!body.ok) return body.response;
    const b = body.value;
    const out = await deps.developers.make(c.get("member"), c.req.param("id"), {
      agentId: b.agentId,
      limits: {
        perPaymentMinor: b.limitPerPayment === null ? null : BigInt(b.limitPerPayment.minor),
        perDayMinor: b.limitPerDay === null ? null : BigInt(b.limitPerDay.minor),
        requestsPerMinute: b.limitRequestsPerMinute,
      },
    });
    return answerNewKey(c, out, KEYS_ONLY);
  });

  return app;
}

/** The public Developers page form: no sign-in, so no workspace either. */
export function publicDevelopersRoutes(deps: ApiDeps, siteKey: string | null = null): Hono {
  const app = new Hono();
  app.post("/key-requests", async (c) => {
    c.header("Cache-Control", "no-store");
    const body = await readBody(c, v1.publicKeyRequestBody);
    if (!body.ok) return body.response;
    const b = body.value;
    const out = await deps.developers.askPublic(addressHash(c, siteKey), {
      name: b.name.trim(),
      email: b.email,
      company: b.company === undefined ? null : b.company.trim(),
      purpose: b.purpose.trim(),
      framework: b.framework.trim(),
      monthlyPayments: b.monthlyPayments,
      callbackUrl: b.callbackUrl ?? null,
    });
    if (out.kind === "rate_limited") {
      c.header("Retry-After", "3600");
      return fail(c, 429, "rate_limited", "Too many requests from here. Try again in an hour.");
    }
    return c.json<v1.PublicKeyRequestResponse>({ received: true }, 202);
  });
  return app;
}
