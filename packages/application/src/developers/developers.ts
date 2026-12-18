/**
 * Developers (ADR 0018, 4.9; ADR 0016 rules 39 to 42): keys, key requests
 * and the public Developers page form.
 *
 * Owners and developers see keys and requests and ask for keys; a
 * developer only ever sees or asks for sandbox ones (rule 5). Only you
 * approve a request, in the console (rule 39). Once approved, an owner or
 * developer makes the key here and is shown it once (rule 42); after that
 * only its prefix. Only owners rotate or revoke.
 */
import type { Member } from "../member/ports";
import type { KeyMinter } from "../platform/ports";
import type { Instant } from "@ase/domain";
import type {
  AgentRecord,
  DevelopersStore,
  KeyEnvironment,
  KeyLimits,
  KeyRecord,
  KeyRequestCursor,
  KeyRequestRecord,
  KeyScope,
  PublicKeyRequest,
  PublicKeyRequests,
} from "./ports";

export const KEY_REQUESTS_PAGE_MAX = 50;
/** Requests from one address in one hour on the public form. */
export const PUBLIC_REQUESTS_PER_HOUR = 5;
/** What a request from the public page asks for (assumption, unit 26). */
export const PUBLIC_REQUEST_SCOPES: readonly KeyScope[] = ["payments:create", "receipts:read"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const notFound = { kind: "not_found" } as const;
type NotFound = typeof notFound;

const seesKeys = (m: Member) => m.role === "owner" || m.role === "developer";
/** A developer works with sandbox keys only (rule 5). */
const mayUse = (m: Member, environment: KeyEnvironment) =>
  m.role === "owner" || environment === "sandbox";

export interface DevelopersDeps {
  readonly store: DevelopersStore;
  readonly minter: KeyMinter;
}

export function listKeys(store: DevelopersStore) {
  return async (member: Member): Promise<Forbidden | { kind: "keys"; keys: KeyRecord[] }> => {
    if (!seesKeys(member)) return forbidden;
    const keys = await store.inWorkspace(member.workspaceId, (tx) => tx.keys());
    return { kind: "keys", keys: keys.filter((k) => mayUse(member, k.environment)) };
  };
}

export interface KeyRequestInput {
  readonly purpose: string;
  readonly environment: KeyEnvironment;
  readonly scopes: readonly KeyScope[];
}

export function askForKey(store: DevelopersStore) {
  return async (
    member: Member,
    input: KeyRequestInput,
  ): Promise<
    | Forbidden
    /** A key lives in its workspace, so it matches the workspace's kind. */
    | { kind: "wrong_environment"; workspace: KeyEnvironment }
    | { kind: "asked"; request: KeyRequestRecord }
  > => {
    if (!seesKeys(member) || !mayUse(member, input.environment)) return forbidden;
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const workspace = await tx.workspaceKind();
      if (workspace !== input.environment) return { kind: "wrong_environment", workspace } as const;
      const profile = await tx.profile(member.userId);
      if (profile === null) throw new Error(`no sign-in record for member ${member.userId}`);
      const id = await tx.ask(member.userId, {
        email: profile.email,
        // 0027 needs a name; a person who never gave one is named by email.
        name: profile.name ?? profile.email,
        purpose: input.purpose,
        environment: input.environment,
        scopes: input.scopes,
      });
      const request = await tx.request(id);
      if (request === null) throw new Error(`key request ${id} vanished`);
      return { kind: "asked", request } as const;
    });
  };
}

export function listKeyRequests(store: DevelopersStore) {
  return async (
    member: Member,
    before: KeyRequestCursor | null,
    limit: number,
  ): Promise<
    Forbidden | { kind: "page"; items: readonly KeyRequestRecord[]; next: KeyRequestCursor | null }
  > => {
    if (!seesKeys(member)) return forbidden;
    const size = Math.min(Math.max(Math.trunc(limit), 1), KEY_REQUESTS_PAGE_MAX);
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const rows = await tx.requests(before, size + 1, member.role !== "owner");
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

export type NewKeyOutcome =
  | Forbidden
  | NotFound
  /** The request is waiting for you, or you rejected it. */
  | { readonly kind: "not_approved" }
  /** This request already made its key; rotate that one instead. */
  | { readonly kind: "already_made" }
  /** No such agent here, or it is the payments desk, which has no keys. */
  | { readonly kind: "no_agent" }
  /** The key is revoked, so it can't be rotated. */
  | { readonly kind: "revoked" }
  | { readonly kind: "made"; readonly key: KeyRecord; readonly secret: string };

async function madeKey(
  keys: () => Promise<readonly KeyRecord[]>,
  keyId: string,
  secret: string,
): Promise<NewKeyOutcome> {
  const key = (await keys()).find((k) => k.id === keyId);
  if (key === undefined) throw new Error(`key ${keyId} vanished`);
  return { kind: "made", key, secret };
}

export function makeKey(deps: DevelopersDeps) {
  return async (
    member: Member,
    requestId: string,
    input: { readonly agentId: string; readonly limits: KeyLimits },
  ): Promise<NewKeyOutcome> => {
    if (!seesKeys(member)) return forbidden;
    if (!UUID.test(requestId)) return notFound;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const request = await tx.request(requestId.toLowerCase());
      if (request === null || !mayUse(member, request.environment)) return notFound;
      if (request.status !== "approved") return { kind: "not_approved" } as const;
      if (request.keyId !== null) return { kind: "already_made" } as const;
      const agent = UUID.test(input.agentId) ? await tx.agent(input.agentId.toLowerCase()) : null;
      if (agent === null || agent.isDesk) return { kind: "no_agent" } as const;
      const minted = deps.minter.mint();
      const out = await tx.createKey(
        member.userId,
        request.id,
        input.agentId.toLowerCase(),
        minted,
        input.limits,
      );
      if (out.kind === "refused") return forbidden;
      return madeKey(() => tx.keys(), out.keyId, minted.key);
    });
  };
}

export function rotateKey(deps: DevelopersDeps) {
  return async (member: Member, keyId: string): Promise<NewKeyOutcome> => {
    if (member.role !== "owner") return forbidden;
    if (!UUID.test(keyId)) return notFound;
    return deps.store.inWorkspace(member.workspaceId, async (tx) => {
      const key = (await tx.keys()).find((k) => k.id === keyId.toLowerCase());
      if (key === undefined) return notFound;
      if (key.revokedAt !== null) return { kind: "revoked" } as const;
      const minted = deps.minter.mint();
      const out = await tx.rotate(member.userId, key.id, minted);
      if (out.kind === "refused") return forbidden;
      return madeKey(() => tx.keys(), out.keyId, minted.key);
    });
  };
}

export function revokeKey(store: DevelopersStore) {
  return async (
    member: Member,
    keyId: string,
  ): Promise<Forbidden | NotFound | { kind: "revoked"; key: KeyRecord }> => {
    if (member.role !== "owner") return forbidden;
    if (!UUID.test(keyId)) return notFound;
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const id = keyId.toLowerCase();
      const before = (await tx.keys()).find((k) => k.id === id);
      if (before === undefined) return notFound;
      // Revoking twice changes nothing: the first time stands.
      if (before.revokedAt === null) await tx.revoke(member.userId, id);
      const key = (await tx.keys()).find((k) => k.id === id);
      if (key === undefined) throw new Error(`key ${id} vanished`);
      return { kind: "revoked", key } as const;
    });
  };
}

export function askFromPublicPage(requests: PublicKeyRequests) {
  return async (
    addressHash: string,
    request: PublicKeyRequest,
  ): Promise<{ readonly kind: "rate_limited" } | { readonly kind: "received" }> => {
    if ((await requests.count(addressHash)) > PUBLIC_REQUESTS_PER_HOUR) {
      return { kind: "rate_limited" };
    }
    await requests.ask(request);
    return { kind: "received" };
  };
}

/** One agent on screen 27: who it is and whether it can still reach Àṣẹ. */
export interface AgentView {
  readonly agent: AgentRecord;
  /** Keys not yet revoked. An agent with none is disconnected. */
  readonly activeKeys: number;
  /** The latest use of any of its keys, revoked ones included. */
  readonly lastUsedAt: Instant | null;
}

/** Everyone but developers, who work from Developers > Keys (rule 5). */
const seesAgents = (m: Member) => m.role !== "developer";

function viewsOf(agents: readonly AgentRecord[], keys: readonly KeyRecord[]): AgentView[] {
  return agents.map((agent) => {
    const own = keys.filter((k) => k.agentId === agent.id);
    let lastUsedAt: Instant | null = null;
    for (const k of own) {
      if (k.lastUsedAt !== null && (lastUsedAt === null || k.lastUsedAt > lastUsedAt)) {
        lastUsedAt = k.lastUsedAt;
      }
    }
    return { agent, activeKeys: own.filter((k) => k.revokedAt === null).length, lastUsedAt };
  });
}

/** Screen 27: the workspace's agents, oldest first. */
export function listAgents(store: DevelopersStore) {
  return async (member: Member): Promise<Forbidden | { kind: "agents"; agents: AgentView[] }> => {
    if (!seesAgents(member)) return forbidden;
    return store.inWorkspace(member.workspaceId, async (tx) => ({
      kind: "agents",
      agents: viewsOf(await tx.agents(), await tx.keys()),
    }));
  };
}

/**
 * Screen 27's Disconnect: revokes every key the agent holds, in one
 * transaction, so it can't ask for anything again until an owner makes it a
 * new key from an approved request. Owners only. Disconnecting twice
 * changes nothing.
 */
export function disconnectAgent(store: DevelopersStore) {
  return async (
    member: Member,
    agentId: string,
  ): Promise<Forbidden | NotFound | { kind: "disconnected"; agent: AgentView }> => {
    if (member.role !== "owner") return forbidden;
    if (!UUID.test(agentId)) return notFound;
    const id = agentId.toLowerCase();
    return store.inWorkspace(member.workspaceId, async (tx) => {
      const agent = (await tx.agents()).find((a) => a.id === id);
      if (agent === undefined) return notFound;
      for (const key of await tx.keys()) {
        if (key.agentId === id && key.revokedAt === null) await tx.revoke(member.userId, key.id);
      }
      const [view] = viewsOf([agent], await tx.keys());
      if (view === undefined) throw new Error(`agent ${id} vanished`);
      return { kind: "disconnected", agent: view } as const;
    });
  };
}
