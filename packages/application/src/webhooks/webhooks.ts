/**
 * Webhooks to agents (ADR 0018, Q2 a; ADR 0016 rules 5 and 41).
 *
 * Who manages addresses: an owner always; a developer only in a sandbox
 * workspace (rule 5); an agent key only with the webhooks:manage scope.
 * Approvers, payers and viewers don't. The signing secret is shown once,
 * when the address is added, and kept sealed after that.
 *
 * Sending is the worker's: deliverWebhooks claims what is due, signs each
 * body with the address's secret and records how the address answered.
 */
import type { Clock } from "../ports";
import type { KeyedAgent } from "../intents/authenticate-agent";
import { keyHasScope } from "../intents/authenticate-agent";
import type { Member } from "../member/ports";
import type {
  AddressGuard,
  DeliveryCursor,
  DueDelivery,
  SecretSealer,
  WebhookCaller,
  WebhookCrypto,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
  WebhookEvent,
  WebhookOutbox,
  WebhookSender,
  WebhooksStore,
  WebhooksTransaction,
} from "./ports";

export const DELIVERIES_PAGE_MAX = 50;
/** A claimed delivery belongs to one worker for this long. */
export const WEBHOOK_LEASE_MS = 30_000;
/**
 * How many deliveries one tick sends at most, all at once. With the
 * sender's 5 s limit a tick spends at most about 5 s here, inside the
 * function's time on the API host.
 */
export const WEBHOOK_BATCH = 8;
export const WEBHOOK_SIGNATURE_HEADER = "Ase-Signature";
export const WEBHOOK_DELIVERY_HEADER = "Ase-Delivery";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const notFound = { kind: "not_found" } as const;
type NotFound = typeof notFound;

/** A person, or an agent key, asking about the workspace's webhooks. */
export type WebhookActor =
  | { readonly kind: "person"; readonly member: Member }
  | { readonly kind: "key"; readonly agent: KeyedAgent };

const workspaceOf = (a: WebhookActor) =>
  a.kind === "person" ? a.member.workspaceId : a.agent.workspaceId;

const callerOf = (a: WebhookActor): WebhookCaller =>
  a.kind === "person"
    ? { kind: "person", userId: a.member.userId }
    : { kind: "key", keyId: a.agent.key.keyId };

/** Rule 5 and the key scope. Needs the transaction for the workspace's kind. */
async function mayManage(a: WebhookActor, tx: WebhooksTransaction): Promise<boolean> {
  if (a.kind === "key") return keyHasScope(a.agent, "webhooks:manage");
  if (a.member.role === "owner") return true;
  if (a.member.role !== "developer") return false;
  return (await tx.workspaceKind()) === "sandbox";
}

export interface WebhookDeps {
  readonly store: WebhooksStore;
  /** Null when no sealing key is set: addresses can't be added. */
  readonly sealer: SecretSealer | null;
  readonly crypto: WebhookCrypto;
  readonly guard: AddressGuard;
}

export function listWebhookEndpoints(store: WebhooksStore) {
  return async (
    actor: WebhookActor,
  ): Promise<Forbidden | { kind: "endpoints"; endpoints: readonly WebhookEndpointRecord[] }> =>
    store.inWorkspace(workspaceOf(actor), async (tx) => {
      if (!(await mayManage(actor, tx))) return forbidden;
      return { kind: "endpoints", endpoints: await tx.endpoints() } as const;
    });
}

export function addWebhookEndpoint(deps: WebhookDeps) {
  return async (
    actor: WebhookActor,
    input: { readonly url: string; readonly events: readonly WebhookEvent[] },
  ): Promise<
    | Forbidden
    /** No sealing key is set, so a secret can't be kept. */
    | { readonly kind: "unavailable" }
    | { readonly kind: "not_public" }
    | { readonly kind: "unresolvable" }
    | { readonly kind: "too_many" }
    | {
        readonly kind: "added";
        readonly endpoint: WebhookEndpointRecord;
        readonly secret: string;
      }
  > => {
    const ws = workspaceOf(actor);
    const allowed = await deps.store.inWorkspace(ws, (tx) => mayManage(actor, tx));
    if (!allowed) return forbidden;
    if (deps.sealer === null) return { kind: "unavailable" };
    // Checked outside the transaction: a name lookup can be slow.
    const check = await deps.guard.check(input.url);
    if (check !== "ok") return { kind: check };
    const secret = deps.crypto.newSecret();
    const sealed = deps.sealer.seal(secret);
    const events = [...new Set(input.events)];
    return deps.store.inWorkspace(ws, async (tx) => {
      const endpoint = await tx.create(callerOf(actor), input.url, events, sealed);
      if (endpoint === null) return { kind: "too_many" } as const;
      return { kind: "added", endpoint, secret } as const;
    });
  };
}

export function disableWebhookEndpoint(store: WebhooksStore) {
  return async (
    actor: WebhookActor,
    id: string,
  ): Promise<
    | Forbidden
    | NotFound
    | { readonly kind: "already_off"; readonly endpoint: WebhookEndpointRecord }
    | { readonly kind: "disabled"; readonly endpoint: WebhookEndpointRecord }
  > => {
    if (!UUID.test(id)) return notFound;
    return store.inWorkspace(workspaceOf(actor), async (tx) => {
      if (!(await mayManage(actor, tx))) return forbidden;
      const before = await tx.endpoint(id.toLowerCase());
      if (before === null) return notFound;
      if (before.disabledAt !== null) return { kind: "already_off", endpoint: before } as const;
      const turnedOff = await tx.disable(before.id, actor.kind === "key" ? "by_key" : "by_person");
      const after = await tx.endpoint(before.id);
      if (after === null) throw new Error(`webhook endpoint ${before.id} vanished`);
      return { kind: turnedOff ? "disabled" : "already_off", endpoint: after } as const;
    });
  };
}

export function listWebhookDeliveries(store: WebhooksStore) {
  return async (
    actor: WebhookActor,
    endpointId: string,
    before: DeliveryCursor | null,
    limit: number,
  ): Promise<
    | Forbidden
    | NotFound
    | {
        readonly kind: "page";
        readonly items: readonly WebhookDeliveryRecord[];
        readonly next: DeliveryCursor | null;
      }
  > => {
    if (!UUID.test(endpointId)) return notFound;
    const size = Math.min(Math.max(Math.trunc(limit), 1), DELIVERIES_PAGE_MAX);
    return store.inWorkspace(workspaceOf(actor), async (tx) => {
      if (!(await mayManage(actor, tx))) return forbidden;
      const endpoint = await tx.endpoint(endpointId.toLowerCase());
      if (endpoint === null) return notFound;
      const rows = await tx.deliveries(endpoint.id, before, size + 1);
      const items = rows.slice(0, size);
      const last = items.at(-1);
      return {
        kind: "page",
        items,
        next:
          rows.length > size && last !== undefined
            ? { createdAt: last.createdAt, id: last.id }
            : null,
      } as const;
    });
  };
}

// --- The worker ------------------------------------------------------------------------

export interface DeliverDeps {
  readonly outbox: WebhookOutbox;
  readonly sender: WebhookSender;
  readonly sealer: SecretSealer;
  readonly crypto: WebhookCrypto;
  readonly guard: AddressGuard;
  readonly clock: Clock;
}

export interface DeliveryReport {
  readonly delivered: number;
  readonly failed: number;
}

/** The exact bytes sent and signed; matches v1.webhookPayload. */
export function webhookBody(d: DueDelivery): string {
  return JSON.stringify({
    id: d.id,
    event: d.event,
    createdAt: new Date(d.createdAt).toISOString(),
    intentId: d.intentId,
    status: d.intentStatus,
  });
}

async function deliverOne(deps: DeliverDeps, d: DueDelivery): Promise<boolean> {
  const fail = async (status: number | null, error: string) => {
    await deps.outbox.failed(d.id, status, error, deps.clock.now());
    return false;
  };
  // Checked again on every try: a name can be pointed somewhere private
  // after the address was added.
  const check = await deps.guard.check(d.url);
  if (check !== "ok") {
    return fail(null, check === "not_public" ? "address is not public" : "address did not resolve");
  }
  let secret: string;
  try {
    secret = deps.sealer.open(d.sealedSecret);
  } catch {
    return fail(null, "secret could not be opened");
  }
  const body = webhookBody(d);
  const timestamp = Math.floor(deps.clock.now() / 1000);
  const signature = deps.crypto.sign(secret, timestamp, body);
  const result = await deps.sender.post(
    d.url,
    {
      "content-type": "application/json",
      "user-agent": "Ase-Webhooks/1",
      [WEBHOOK_SIGNATURE_HEADER.toLowerCase()]: `t=${timestamp},v1=${signature}`,
      [WEBHOOK_DELIVERY_HEADER.toLowerCase()]: d.id,
    },
    body,
  );
  if (result.kind === "failed") return fail(null, result.error);
  if (result.status >= 200 && result.status < 300) {
    await deps.outbox.delivered(d.id, result.status, deps.clock.now());
    return true;
  }
  return fail(result.status, `answered ${result.status}`);
}

/** One round: claim what is due and send it, a few at a time. */
export async function deliverWebhooks(
  deps: DeliverDeps,
  batch = WEBHOOK_BATCH,
): Promise<DeliveryReport> {
  const due = await deps.outbox.claim(batch, WEBHOOK_LEASE_MS, deps.clock.now());
  const results = await Promise.all(due.map((d) => deliverOne(deps, d)));
  const delivered = results.filter(Boolean).length;
  return { delivered, failed: results.length - delivered };
}
