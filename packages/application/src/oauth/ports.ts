import type { OAuthScope, RegisteredClient } from "@ase/domain";

/** Letters and digits from a secure source. */
export interface OAuthRandom {
  alnum(length: number): string;
}

export interface ConsentRequest {
  readonly id: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly scopes: readonly OAuthScope[];
  readonly expiresAtMs: number;
}

export interface ConsentWorkspace {
  readonly id: string;
  readonly name: string;
  readonly kind: "sandbox" | "live";
  /** An active sandbox: the only kind a connection can go to for now (rule 2). */
  readonly usable: boolean;
}

export interface Redirect {
  readonly redirectUri: string;
  readonly state: string | null;
}

export type ApproveOutcome =
  | ({ readonly kind: "approved" } & Redirect)
  | { readonly kind: "not_found" }
  | { readonly kind: "answered" }
  | { readonly kind: "not_owner" }
  | { readonly kind: "not_sandbox" }
  | { readonly kind: "invalid" };

export interface IssuedPair {
  readonly keyId: string;
  readonly scopes: readonly OAuthScope[];
}

/** Migration 0047's functions. Every secret arrives here already hashed. */
export interface OAuthStore {
  registerClient(
    clientId: string,
    name: string,
    redirectUris: readonly string[],
    fromHash: string,
  ): Promise<boolean>;
  client(clientId: string): Promise<RegisteredClient | null>;
  start(input: {
    readonly client: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly scopes: readonly OAuthScope[];
    readonly state: string | null;
    readonly resource: string;
  }): Promise<string>;
  request(requestId: string): Promise<ConsentRequest | null>;
  workspaces(userId: string): Promise<readonly ConsentWorkspace[]>;
  approve(input: {
    readonly userId: string;
    readonly requestId: string;
    readonly workspaceId: string;
    readonly budgetMinor: bigint;
    readonly capMinor: bigint;
    readonly codeHash: string;
    readonly keyPrefix: string;
    readonly keyHash: string;
  }): Promise<ApproveOutcome>;
  deny(userId: string, requestId: string): Promise<Redirect | null>;
  code(codeHash: string): Promise<{
    readonly client: string;
    readonly redirectUri: string;
    readonly codeChallenge: string;
    readonly resource: string;
  } | null>;
  redeem(codeHash: string, accessHash: string, refreshHash: string): Promise<IssuedPair | null>;
  refresh(
    oldHash: string,
    client: string,
    accessHash: string,
    refreshHash: string,
  ): Promise<IssuedPair | null>;
}
