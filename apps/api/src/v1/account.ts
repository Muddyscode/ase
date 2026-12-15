/**
 * /v1/account (ADR 0015): any signed-in person, member or not. Where their
 * access stands, and asking for a sandbox. Signing in records the person, so
 * the admin console can count sign-ins.
 */
import type { Account } from "@ase/application";
import { accessRequestBody, type AccountResponse } from "@ase/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { personAuth, type PersonEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const MAX_BODY = 4096;
const iso = (ms: number) => new Date(ms).toISOString();

function accountWire(a: Account): AccountResponse {
  return {
    userId: a.identity.userId,
    email: a.identity.email,
    operator: a.operator,
    membership: a.membership,
    request:
      a.request === null
        ? null
        : {
            id: a.request.id,
            status: a.request.status,
            createdAt: iso(a.request.createdAt),
            decidedAt: a.request.decidedAt === null ? null : iso(a.request.decidedAt),
          },
    askAgainAt: a.askAgainAt === null ? null : iso(a.askAgainAt),
  };
}

const FIELD_MESSAGES = {
  name: "Give your name, up to 100 characters.",
  building: "Say in up to 500 characters what you will build with Àṣẹ.",
  company: "A company name can be up to 100 characters.",
} as const;

export function accountRoutes(deps: ApiDeps): Hono<PersonEnv> {
  const app = new Hono<PersonEnv>();
  app.use("*", personAuth(deps));

  app.get("/", async (c) => {
    return c.json<AccountResponse>(accountWire(await deps.platform.account(c.get("identity"))));
  });

  app.post(
    "/access-request",
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) =>
        fail(c, 413, "payload_too_large", `The body must be at most ${MAX_BODY} bytes.`),
    }),
    async (c) => {
      const parsed = accessRequestBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return fail(c, 400, "validation_failed", "Send name, building and, if you like, company.");
      }
      const identity = c.get("identity");
      const out = await deps.platform.requestAccess(identity, {
        name: parsed.data.name,
        building: parsed.data.building,
        company: parsed.data.company ?? null,
      });
      switch (out.kind) {
        case "created":
          return c.json<AccountResponse>(accountWire(await deps.platform.account(identity)), 201);
        case "invalid":
          return fail(c, 400, "validation_failed", FIELD_MESSAGES[out.field], {
            field: out.field,
          });
        case "member":
          return fail(c, 409, "conflict", "This account already has a workspace.");
        case "waiting":
          return fail(c, 409, "conflict", "Your request is already waiting for a person.");
        case "too_soon":
          return fail(c, 409, "conflict", `You can ask again from ${iso(out.askAgainAt)}.`, {
            askAgainAt: iso(out.askAgainAt),
          });
      }
    },
  );

  return app;
}
