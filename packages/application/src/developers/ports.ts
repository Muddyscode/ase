/**
 * Ports for Developers (ADR 0018, 4.9; migrations 0027 and 0033): API keys,
 * key requests and the public Developers page form. The key itself is
 * minted by a KeyMinter; only its prefix and hash reach the database.
 */
import type { Instant, WorkspaceId } from "@ase/domain";
import type { MintedKey } from "../platform/ports";

export const KEY_SCOPES = ["payments:create", "receipts:read", "webhooks:manage"] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

export const KEY_ENVIRONMENTS = ["sandbox", "live"] as const;
export type KeyEnvironment = (typeof KEY_ENVIRONMENTS)[number];

/** Null means no limit beyond the agent's mandates. Money in kobo. */
export interface KeyLimits {
  readonly perPaymentMinor: bigint | null;
  readonly perDayMinor: bigint | null;
  readonly requestsPerMinute: number | null;
}

export interface KeyRecord {
  readonly id: string;
  readonly prefix: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly environment: KeyEnvironment;
  readonly scopes: readonly KeyScope[];
  readonly limits: KeyLimits;
  readonly createdAt: Instant;
  readonly lastUsedAt: Instant | null;
  readonly revokedAt: Instant | null;
}

export const KEY_REQUEST_SOURCES = ["app", "public_page", "onboarding"] as const;
export type KeyRequestSource = (typeof KEY_REQUEST_SOURCES)[number];

export const KEY_REQUEST_STATES = ["pending", "approved", "rejected"] as const;
export type KeyRequestState = (typeof KEY_REQUEST_STATES)[number];

export interface KeyRequestRecord {
  readonly id: string;
  readonly source: KeyRequestSource;
  readonly environment: KeyEnvironment;
  readonly scopes: readonly KeyScope[];
  readonly purpose: string;
  readonly status: KeyRequestState;
  readonly createdAt: Instant;
  readonly decidedAt: Instant | null;
  /** The operator's note when deciding, if any. */
  readonly decisionNote: string | null;
  /** The key made from this request once approved, if made yet. */
  readonly keyId: string | null;
}

export interface KeyRequestCursor {
  readonly createdAt: Instant;
  readonly id: string;
}

/** What 0027's request_key stores for a request from the app. */
export interface AppKeyRequest {
  readonly email: string;
  readonly name: string;
  readonly purpose: string;
  readonly environment: KeyEnvironment;
  readonly scopes: readonly KeyScope[];
}

export type KeyWrite =
  | { readonly kind: "made"; readonly keyId: string }
  /** 0027 refused: the role, the request or the workspace's sandbox state. */
  | { readonly kind: "refused" };

/** An agent of the workspace, never the payments desk (screen 27). */
export interface AgentRecord {
  readonly id: string;
  readonly name: string;
  readonly status: "active" | "paused";
  readonly createdAt: Instant;
}

export interface DevelopersTransaction {
  /** A live workspace holds live keys, a sandbox one sandbox keys (0027). */
  workspaceKind(): Promise<KeyEnvironment>;
  keys(): Promise<readonly KeyRecord[]>;
  /** Oldest first, without the payments desk, which has no keys. */
  agents(): Promise<readonly AgentRecord[]>;
  /** Newest first. `sandboxOnly` leaves out live requests (developers). */
  requests(
    before: KeyRequestCursor | null,
    limit: number,
    sandboxOnly: boolean,
  ): Promise<readonly KeyRequestRecord[]>;
  request(id: string): Promise<KeyRequestRecord | null>;
  /** The person's sign-in email and name. Null if Supabase has no such user. */
  profile(userId: string): Promise<{ readonly email: string; readonly name: string | null } | null>;
  /** null: no such agent here. */
  agent(agentId: string): Promise<{ readonly isDesk: boolean } | null>;
  ask(userId: string, request: AppKeyRequest): Promise<string>;
  createKey(
    userId: string,
    requestId: string,
    agentId: string,
    minted: Pick<MintedKey, "prefix" | "hash">,
    limits: KeyLimits,
  ): Promise<KeyWrite>;
  rotate(
    userId: string,
    keyId: string,
    minted: Pick<MintedKey, "prefix" | "hash">,
  ): Promise<KeyWrite>;
  revoke(userId: string, keyId: string): Promise<void>;
}

export interface DevelopersStore {
  inWorkspace<T>(
    workspaceId: WorkspaceId,
    fn: (tx: DevelopersTransaction) => Promise<T>,
  ): Promise<T>;
}

/** How many payments a month a developer expects, in bands (screen 52). */
export const MONTHLY_PAYMENT_BANDS = [
  "under_100",
  "100_to_1000",
  "1000_to_10000",
  "over_10000",
] as const;
export type MonthlyPayments = (typeof MONTHLY_PAYMENT_BANDS)[number];

/** The public Developers page form (source `public_page`). */
export interface PublicKeyRequest {
  readonly name: string;
  readonly email: string;
  readonly company: string | null;
  readonly purpose: string;
  /** The agent or framework they build with. */
  readonly framework: string;
  readonly monthlyPayments: MonthlyPayments;
  /** Kept for the console to read; Àṣẹ never calls it. */
  readonly callbackUrl: string | null;
}

export interface PublicKeyRequests {
  /** Counts this request for the address and answers the count this hour. */
  count(addressHash: string): Promise<number>;
  ask(request: PublicKeyRequest): Promise<void>;
}
