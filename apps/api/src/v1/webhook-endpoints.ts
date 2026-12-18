/**
 * Webhook addresses (ADR 0018, Q2 a; unit 29). The same paths serve a
 * person (screen 54, Developers > Webhooks) and an agent key with the
 * webhooks:manage scope; which one is asking is told by the bearer.
 *
 * GET    /webhook-endpoints                    the workspace's addresses
 * POST   /webhook-endpoints                    add one; the secret is shown once
 * POST   /webhook-endpoints/{id}/disable       turn one off (it stays off)
 * GET    /webhook-endpoints/{id}/deliveries    what was sent and how it went
 */
import type {
  KeyedAgent,
  Member,
  WebhookActor,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
} from "@ase/application";
import { v1 } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { agentAuth, bearsAgentKey, memberAuth, type AgentEnv, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

type Env = { Variables: { actor: WebhookActor; agent: KeyedAgent; member: Member } };

const CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const NOT_FOUND = "No such webhook address in this workspace.";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export const endpointWire = (e: WebhookEndpointRecord): v1.WebhookEndpoint => ({
  id: e.id,
  url: e.url,
  events: [...e.events],
  createdAt: new Date(e.createdAt).toISOString(),
  disabledAt: iso(e.disabledAt),
  disabledReason: e.disabledReason,
});

const deliveryWire = (d: WebhookDeliveryRecord): v1.WebhookDeliveryItem => ({
  id: d.id,
  event: d.event,
  intentId: d.intentId,
  state: d.state,
  attempts: d.attempts,
  lastStatus: d.lastStatus,
  lastError: d.lastError,
  nextAttemptAt: iso(d.nextAttemptAt),
  createdAt: new Date(d.createdAt).toISOString(),
  deliveredAt: iso(d.deliveredAt),
});

function forbidden(c: Context<Env>) {
  return c.get("actor").kind === "key"
    ? fail(c, 403, "forbidden", "This key does not have the webhooks:manage scope.")
    : fail(
        c,
        403,
        "forbidden",
        "Only owners manage webhooks, and developers in a sandbox workspace.",
      );
}

export function webhookEndpointRoutes(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();

  // A key, or a person: each signs in its own way, then the same routes run.
  const who: MiddlewareHandler<Env> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (bearsAgentKey(c.req.header("authorization"))) {
      // Env holds every variable both sign-ins set, so each sees its own.
      return agentAuth(deps)(c as unknown as Context<AgentEnv, string>, async () => {
        c.set("actor", { kind: "key", agent: c.get("agent") });
        await next();
      });
    }
    return memberAuth(deps)(c as unknown as Context<MemberEnv, string>, async () => {
      c.set("actor", { kind: "person", member: c.get("member") });
      await next();
    });
  };
  for (const path of ["/webhook-endpoints", "/webhook-endpoints/*"]) app.use(path, who);

  app.get("/webhook-endpoints", async (c) => {
    const out = await deps.webhooks.list(c.get("actor"));
    if (out.kind === "forbidden") return forbidden(c);
    return c.json<v1.WebhookEndpointsResponse>({ items: out.endpoints.map(endpointWire) });
  });

  app.post("/webhook-endpoints", async (c) => {
    const body = await readBody(c, v1.createWebhookEndpointRequest);
    if (!body.ok) return body.response;
    const out = await deps.webhooks.add(c.get("actor"), body.value);
    switch (out.kind) {
      case "forbidden":
        return forbidden(c);
      case "unavailable":
        return fail(
          c,
          503,
          "unavailable",
          "Webhooks can't be added right now. Nothing was saved. Try again later.",
        );
      case "not_public":
        return fail(
          c,
          422,
          "validation_failed",
          "Use a public https address with a host name. Private, local and bare IP addresses are refused.",
          { field: "url" },
        );
      case "unresolvable":
        return fail(
          c,
          422,
          "validation_failed",
          "That host name doesn't resolve. Check the address.",
          {
            field: "url",
          },
        );
      case "too_many":
        return fail(
          c,
          409,
          "conflict",
          "This workspace already has 10 working webhook addresses. Turn one off first.",
        );
      case "added":
        return c.json<v1.CreateWebhookEndpointResponse>(
          { endpoint: endpointWire(out.endpoint), secret: out.secret },
          201,
        );
    }
  });

  app.post("/webhook-endpoints/:id/disable", async (c) => {
    const out = await deps.webhooks.disable(c.get("actor"), c.req.param("id"));
    switch (out.kind) {
      case "forbidden":
        return forbidden(c);
      case "not_found":
        return fail(c, 404, "not_found", NOT_FOUND);
      case "already_off":
      case "disabled":
        // Turning off twice is the same as once.
        return c.json<v1.WebhookEndpoint>(endpointWire(out.endpoint));
    }
  });

  app.get("/webhook-endpoints/:id/deliveries", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    const cursor = q.success && q.data.before !== undefined ? CURSOR.exec(q.data.before) : null;
    if (!q.success || (q.data.before !== undefined && cursor === null)) {
      return fail(c, 400, "validation_failed", "Use before (a cursor) and limit 1 to 50.");
    }
    const out = await deps.webhooks.deliveries(
      c.get("actor"),
      c.req.param("id"),
      cursor === null
        ? null
        : { createdAt: instant(Number(cursor[1])), id: (cursor[2] as string).toLowerCase() },
      q.data.limit,
    );
    switch (out.kind) {
      case "forbidden":
        return forbidden(c);
      case "not_found":
        return fail(c, 404, "not_found", NOT_FOUND);
      case "page":
        return c.json<v1.WebhookDeliveriesResponse>({
          items: out.items.map(deliveryWire),
          next: out.next === null ? null : `${out.next.createdAt}_${out.next.id}`,
        });
    }
  });

  return app;
}
