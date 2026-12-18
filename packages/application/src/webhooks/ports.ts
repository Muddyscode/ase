/**
 * Ports for webhooks to agents (ADR 0018, Q2 a; migration 0036). An owner,
 * a developer in a sandbox, or a key with webhooks:manage adds an HTTPS
 * address; when a payment reaches one of its events the database queues a
 * delivery, and the worker sends it, signed with the address's secret.
 */
import type { Instant, WorkspaceId } from "@ase/domain";

export const WEBHOOK_EVENT_NAMES = [
  "intent.approved",
  "intent.blocked",
  "intent.waiting",
  "intent.declined",
  "intent.settled",
  "intent.failed",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENT_NAMES)[number];

export type WebhookOffReason = "by_person" | "by_key" | "failing";

export interface WebhookEndpointRecord {
  readonly id: string;
  readonly url: string;
  readonly events: readonly WebhookEvent[];
  readonly createdAt: Instant;
  readonly disabledAt: Instant | null;
  readonly disabledReason: WebhookOffReason | null;
}

export type DeliveryState = "pending" | "delivered" | "dead";

export interface WebhookDeliveryRecord {
  readonly id: string;
  readonly event: WebhookEvent;
  readonly intentId: string;
  readonly state: DeliveryState;
  readonly attempts: number;
  /** The address's last HTTP answer; null if it never answered. */
  readonly lastStatus: number | null;
  readonly lastError: string | null;
  readonly nextAttemptAt: Instant | null;
  readonly createdAt: Instant;
  readonly deliveredAt: Instant | null;
}

export interface DeliveryCursor {
  readonly createdAt: Instant;
  readonly id: string;
}

/** Who adds or turns off an address. */
export type WebhookCaller =
  | { readonly kind: "person"; readonly userId: string }
  | { readonly kind: "key"; readonly keyId: string };

export interface WebhooksTransaction {
  workspaceKind(): Promise<"sandbox" | "live">;
  /** Newest first; working and turned-off ones alike. */
  endpoints(): Promise<readonly WebhookEndpointRecord[]>;
  endpoint(id: string): Promise<WebhookEndpointRecord | null>;
  /** Null when the workspace already has ten working addresses (0036). */
  create(
    by: WebhookCaller,
    url: string,
    events: readonly WebhookEvent[],
    sealedSecret: string,
  ): Promise<WebhookEndpointRecord | null>;
  /** False if it was already off. */
  disable(id: string, reason: WebhookOffReason): Promise<boolean>;
  /** Newest first. */
  deliveries(
    endpointId: string,
    before: DeliveryCursor | null,
    limit: number,
  ): Promise<readonly WebhookDeliveryRecord[]>;
}

export interface WebhooksStore {
  inWorkspace<T>(workspaceId: WorkspaceId, fn: (tx: WebhooksTransaction) => Promise<T>): Promise<T>;
}

/**
 * Keeps signing secrets sealed at rest (ASSUMPTION, unit 29: AES-256-GCM
 * with a key only the API and worker hold). Signing needs the secret
 * itself, so a one-way hash won't do.
 */
export interface SecretSealer {
  seal(secret: string): string;
  /** Throws if the sealed text was changed or sealed with another key. */
  open(sealed: string): string;
}

export interface WebhookCrypto {
  /** A new signing secret, `whsec_` and 32 random bytes. */
  newSecret(): string;
  /** Hex HMAC-SHA256 of `${timestamp}.${body}` with the secret. */
  sign(secret: string, timestamp: number, body: string): string;
}

/** Whether an address may be called: https, a public name, never a private address. */
export type AddressCheck = "ok" | "not_public" | "unresolvable";
export interface AddressGuard {
  check(url: string): Promise<AddressCheck>;
}

export interface DueDelivery {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly endpointId: string;
  readonly url: string;
  readonly sealedSecret: string;
  readonly event: WebhookEvent;
  readonly intentId: string;
  readonly intentStatus: string;
  readonly createdAt: Instant;
  /** This try's number, from 1. */
  readonly attempt: number;
}

/** The worker's view across workspaces (0036's security-definer functions). */
export interface WebhookOutbox {
  claim(limit: number, leaseMs: number, now: Instant): Promise<readonly DueDelivery[]>;
  delivered(id: string, status: number, now: Instant): Promise<void>;
  /** Schedules the next try, or gives up after the eighth. */
  failed(id: string, status: number | null, error: string, now: Instant): Promise<void>;
}

export type SendResult =
  | { readonly kind: "answered"; readonly status: number }
  | { readonly kind: "failed"; readonly error: string };

export interface WebhookSender {
  /** Posts the body; never follows a redirect, never throws. */
  post(url: string, headers: Readonly<Record<string, string>>, body: string): Promise<SendResult>;
}
