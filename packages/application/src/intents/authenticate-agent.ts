/**
 * AuthenticateAgent (ADR 0006, 2.5 step 1 and A11).
 *
 * Keys look like ase_sk_<12-character prefix>_<32-character secret>, letters
 * and digits. The prefix finds the agent; SHA-256 of the whole key must
 * match the stored hash. Every failure is the same "no", so a caller cannot
 * tell an unknown prefix from a wrong secret.
 */
import type { AgentId, WorkspaceId } from "@ase/domain";
import type { AgentDirectory, KeyGrant, KeyHasher, KeyScope } from "../ports";

export const KEY_PATTERN = /^ase_sk_([A-Za-z0-9]{12})_([A-Za-z0-9]{32})$/;

/** The stored prefix: "ase_" plus the 12 characters, within the column's check. */
export const storedPrefix = (twelve: string): string => `ase_${twelve}`;

export interface AuthenticatedAgent {
  readonly agentId: AgentId;
  readonly workspaceId: WorkspaceId;
}

/** An agent signed in with one of its keys, and what that key may do. */
export interface KeyedAgent extends AuthenticatedAgent {
  readonly key: KeyGrant;
}

export const keyHasScope = (agent: KeyedAgent, scope: KeyScope): boolean =>
  agent.key.scopes.includes(scope);

/** A hash to compare against when the prefix is unknown, so both paths do the same work. */
const DECOY_HASH = "0".repeat(64);

/** An OAuth access token (migration 0047): ase_at_ and 40 letters and digits. */
export const ACCESS_TOKEN_PATTERN = /^ase_at_[A-Za-z0-9]{40}$/;

export function authenticateAgent(directory: AgentDirectory, hasher: KeyHasher) {
  return async (key: string | null): Promise<KeyedAgent | null> => {
    if (key === null) return null;
    if (ACCESS_TOKEN_PATTERN.test(key)) {
      // Agents connected with OAuth (ADR 0019): the token's hash is looked
      // up directly; an expired, unknown or disconnected one finds nothing.
      const found = await directory.findByAccessTokenHash(hasher.sha256Hex(key));
      return found === null
        ? null
        : { agentId: found.agentId, workspaceId: found.workspaceId, key: found.key };
    }
    const match = KEY_PATTERN.exec(key);
    if (match === null) return null;
    const found = await directory.findByKeyPrefix(storedPrefix(match[1] as string));
    const presented = hasher.sha256Hex(key);
    const ok = hasher.equal(presented, found?.apiKeyHash ?? DECOY_HASH);
    if (found === null || !ok) return null;
    // A paused agent is still authenticated: its request is recorded and
    // blocked by hard rule 1, which is more useful to the owner than a 401.
    return { agentId: found.agentId, workspaceId: found.workspaceId, key: found.key };
  };
}
