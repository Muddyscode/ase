/**
 * GET /v1/receipts/keys and GET /v1/receipts/:intentId (ADR 0011, 2.5).
 *
 * The keys are public: anyone holding a receipt can check its signature
 * without asking us. A receipt is shown only to the agent whose intent it
 * is; any other answer is the same 404, so nobody learns another agent's
 * intent exists.
 */
import { getReceipt } from "@ase/application";
import type { IntentId, SealedEntry } from "@ase/domain";
import { Hono } from "hono";
import { agentAuth, type AgentEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = AgentEnv;

/** seq values are bigint; on the wire they are decimal strings, like money. */
function entryWire(e: SealedEntry) {
  return {
    seq: e.seq.toString(),
    kind: e.kind,
    intentId: e.intentId,
    receiptSeq: e.receiptSeq === null ? null : e.receiptSeq.toString(),
    // The exact bytes that were hashed; verify against these, not `body`.
    canonical: e.canonical,
    body: JSON.parse(e.canonical) as unknown,
    hash: e.hash,
    prevHash: e.prevHash,
    signature: e.signature,
    keyId: e.keyId,
  };
}

export function receiptRoutes(deps: ApiDeps): Hono<Env> {
  const app = new Hono<Env>();

  app.get("/keys", (c) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ keys: deps.receipts.keys.publicKeys() }, 200);
  });

  app.use("/:intentId", agentAuth(deps));

  app.get("/:intentId", async (c) => {
    const id = c.req.param("intentId");
    const agent = c.get("agent");
    const view = UUID.test(id)
      ? await getReceipt(
          deps.receipts,
          agent.workspaceId,
          agent.agentId,
          id.toLowerCase() as IntentId,
        )
      : null;
    if (view === null || view.entries.length === 0) {
      return fail(c, 404, "not_found", "No receipt for this intent yet.");
    }
    return c.json(
      { intentId: view.intentId, entries: view.entries.map(entryWire), keys: view.keys },
      200,
    );
  });

  return app;
}
