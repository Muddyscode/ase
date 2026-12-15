/**
 * Sandbox access and the admin console (ADR 0014, 2.2; ADR 0015).
 *
 *   getAccount       who a signed-in person is to Àṣẹ: member, operator, request
 *   requestAccess    a person asks for a sandbox (rules 4 to 6)
 *   adminConsole     the operator's reads and controls (rules 7 to 17)
 *   agentKeys        an owner lists agents and makes a new key (ADR 0014, rule 4)
 *   sandboxAccess    paused and removed sandboxes are refused (rule 13)
 *   dailyLimitFrom   the daily intent limit, for submitSpendIntent (rule 14)
 */
import { instant, type Instant, type WorkspaceId } from "@ase/domain";
import { isStorableText } from "../intents/decide";
import type { DailyLimit } from "../intents/submit-spend-intent";
import { utcDayStart, utcMonthStart } from "../intents/submit-spend-intent";
import type { MemberDirectory, MemberRole } from "../member/ports";
import type { Clock } from "../ports";
import { RequestNotWaitingError } from "./ports";
import type {
  AccessRequestRow,
  AccountStore,
  AdminStore,
  AgentKeyStore,
  AgentSummary,
  Identity,
  KeyMinter,
  Overview,
  QueueItem,
  RequestStatus,
  SandboxAction,
  SandboxRow,
  SandboxStore,
} from "./ports";

/** ADR 0015, Q6: after a rejection a person may ask again after 30 days. */
export const ASK_AGAIN_AFTER_MS = 30 * 86_400_000;
export const NAME_MAX = 100;
export const BUILDING_MAX = 500;
export const COMPANY_MAX = 100;
export const NOTE_MAX = 500;
export const DAILY_LIMIT_MIN = 1;
export const DAILY_LIMIT_MAX = 500;
/** $10,000 a month: a guard far above the $10 default, against a typo. */
export const CLAUDE_LIMIT_MAX_MICRO_USD = 10_000_000_000;

// --- Account ----------------------------------------------------------------

export interface Account {
  readonly identity: Identity;
  readonly operator: boolean;
  readonly membership: { readonly workspaceId: WorkspaceId; readonly role: MemberRole } | null;
  readonly request: AccessRequestRow | null;
  /** After a rejection: when they may ask again. Null when they may ask now or need not. */
  readonly askAgainAt: Instant | null;
}

export function getAccount(deps: {
  readonly accounts: AccountStore;
  readonly directory: MemberDirectory;
  readonly clock: Clock;
}) {
  return async (identity: Identity): Promise<Account> => {
    await deps.accounts.seePerson(identity);
    const [operator, memberships, request] = await Promise.all([
      deps.accounts.isOperator(identity.userId),
      deps.directory.workspacesOf(identity.userId),
      deps.accounts.latestRequest(identity.userId),
    ]);
    return {
      identity,
      operator,
      membership: memberships[0] ?? null,
      request,
      askAgainAt: askAgainAt(request, deps.clock.now()),
    };
  };
}

function askAgainAt(request: AccessRequestRow | null, now: Instant): Instant | null {
  if (request?.status !== "rejected" || request.decidedAt === null) return null;
  const at = request.decidedAt + ASK_AGAIN_AFTER_MS;
  return at > now ? instant(at) : null;
}

export type RequestAccessResult =
  | { readonly kind: "created"; readonly request: AccessRequestRow }
  | { readonly kind: "invalid"; readonly field: "name" | "building" | "company" }
  /** Already in a workspace: nothing to ask for. */
  | { readonly kind: "member" }
  | { readonly kind: "waiting"; readonly request: AccessRequestRow }
  | { readonly kind: "too_soon"; readonly askAgainAt: Instant };

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
// Text Postgres will store, counted as char_length counts it.
const fits = (text: string, max: number) => text.length > 0 && isStorableText(text, max);

export function requestAccess(deps: {
  readonly accounts: AccountStore;
  readonly directory: MemberDirectory;
  readonly clock: Clock;
}) {
  return async (
    identity: Identity,
    input: { readonly name: string; readonly building: string; readonly company: string | null },
  ): Promise<RequestAccessResult> => {
    const name = clean(input.name);
    const building = input.building.trim();
    const company = input.company === null ? "" : clean(input.company);
    if (!fits(name, NAME_MAX)) return { kind: "invalid", field: "name" };
    if (!fits(building, BUILDING_MAX)) return { kind: "invalid", field: "building" };
    if (company !== "" && !fits(company, COMPANY_MAX)) return { kind: "invalid", field: "company" };

    if ((await deps.directory.workspacesOf(identity.userId)).length > 0) return { kind: "member" };
    const latest = await deps.accounts.latestRequest(identity.userId);
    if (latest?.status === "pending") return { kind: "waiting", request: latest };
    if (latest?.status === "approved") return { kind: "member" };
    const again = askAgainAt(latest, deps.clock.now());
    if (again !== null) return { kind: "too_soon", askAgainAt: again };

    const created = await deps.accounts.insertRequest(identity, {
      name,
      building,
      company: company === "" ? null : company,
    });
    if (created === null) {
      // A twin request got in first.
      const waiting = await deps.accounts.latestRequest(identity.userId);
      if (waiting !== null) return { kind: "waiting", request: waiting };
      throw new Error("request refused as a duplicate, but none is waiting");
    }
    return { kind: "created", request: created };
  };
}

// --- Admin ------------------------------------------------------------------

export type AdminResult<T> = { readonly ok: true; readonly value: T } | AdminRefusal;
export type AdminRefusal =
  | { readonly ok: false; readonly reason: "not_operator" }
  | { readonly ok: false; readonly reason: "not_found" }
  | { readonly ok: false; readonly reason: "invalid"; readonly message: string }
  | { readonly ok: false; readonly reason: "conflict"; readonly message: string };

export interface AdminConsole {
  overview(userId: string): Promise<AdminResult<Overview>>;
  requests(userId: string, status: RequestStatus): Promise<AdminResult<readonly QueueItem[]>>;
  sandboxes(userId: string): Promise<AdminResult<readonly SandboxRow[]>>;
  approve(
    userId: string,
    requestId: string,
  ): Promise<AdminResult<{ readonly workspaceId: WorkspaceId; readonly created: boolean }>>;
  reject(userId: string, requestId: string, note: string | null): Promise<AdminResult<true>>;
  sandbox(
    userId: string,
    workspaceId: string,
    action: SandboxAction,
    limit: number | null,
  ): Promise<AdminResult<true>>;
  settings(
    userId: string,
    change: { readonly limitMicroUsd: number | null; readonly checksEnabled: boolean | null },
  ): Promise<AdminResult<{ readonly limitMicroUsd: number; readonly checksEnabled: boolean }>>;
}

const QUEUE_PAGE = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function adminConsole(deps: {
  readonly accounts: AccountStore;
  readonly admin: AdminStore;
  readonly minter: KeyMinter;
  readonly clock: Clock;
}): AdminConsole {
  const { accounts, admin, minter, clock } = deps;
  /** Refuses anyone who is not an operator, before any admin query runs. */
  const asOperator = async <T>(
    userId: string,
    fn: () => Promise<AdminResult<T>>,
  ): Promise<AdminResult<T>> =>
    (await accounts.isOperator(userId)) ? fn() : { ok: false, reason: "not_operator" };
  const ok = <T>(value: T): AdminResult<T> => ({ ok: true, value });
  const window = () => {
    const now = clock.now();
    return { day: utcDayStart(now), month: utcMonthStart(now) };
  };

  return {
    overview: (userId) =>
      asOperator(userId, async () => {
        const w = window();
        return ok(await admin.overview(userId, w.day, w.month));
      }),
    requests: (userId, status) =>
      asOperator(userId, async () => ok(await admin.requests(userId, status, QUEUE_PAGE))),
    sandboxes: (userId) =>
      asOperator(userId, async () => {
        const w = window();
        return ok(await admin.sandboxes(userId, w.day, w.month));
      }),
    approve: (userId, requestId) =>
      asOperator(userId, async () => {
        if (!UUID.test(requestId)) return { ok: false, reason: "not_found" };
        // The sandbox agent gets a key nobody sees: the owner makes the key
        // they will use on the Developers page (ADR 0014, rule 4).
        const { hash, prefix } = minter.mint();
        try {
          const done = await admin.approve(userId, requestId, { hash, prefix });
          return done === null ? { ok: false, reason: "not_found" } : ok(done);
        } catch (error) {
          if (error instanceof RequestNotWaitingError) {
            return { ok: false, reason: "conflict", message: error.message };
          }
          throw error;
        }
      }),
    reject: (userId, requestId, note) =>
      asOperator(userId, async () => {
        if (!UUID.test(requestId)) return { ok: false, reason: "not_found" };
        const text = note === null ? "" : note.trim();
        if (text !== "" && !fits(text, NOTE_MAX)) {
          return {
            ok: false,
            reason: "invalid",
            message: `A note is at most ${NOTE_MAX} characters.`,
          };
        }
        return (await admin.reject(userId, requestId, text === "" ? null : text))
          ? ok(true as const)
          : { ok: false, reason: "conflict", message: "This request is no longer waiting." };
      }),
    sandbox: (userId, workspaceId, action, limit) =>
      asOperator(userId, async () => {
        if (!UUID.test(workspaceId)) return { ok: false, reason: "not_found" };
        if (
          action === "limit" &&
          (limit === null ||
            !Number.isInteger(limit) ||
            limit < DAILY_LIMIT_MIN ||
            limit > DAILY_LIMIT_MAX)
        ) {
          return {
            ok: false,
            reason: "invalid",
            message: `A daily limit is a whole number from ${DAILY_LIMIT_MIN} to ${DAILY_LIMIT_MAX}.`,
          };
        }
        return (await admin.updateSandbox(
          userId,
          workspaceId,
          action,
          action === "limit" ? limit : null,
        ))
          ? ok(true as const)
          : { ok: false, reason: "not_found" };
      }),
    settings: (userId, change) =>
      asOperator(userId, async () => {
        const l = change.limitMicroUsd;
        if (l !== null && (!Number.isSafeInteger(l) || l < 0 || l > CLAUDE_LIMIT_MAX_MICRO_USD)) {
          return {
            ok: false,
            reason: "invalid",
            message: "The monthly Claude limit is between $0 and $10,000.",
          };
        }
        return ok(await admin.updateSettings(userId, l, change.checksEnabled));
      }),
  };
}

// --- Agent keys -------------------------------------------------------------

export type NewKeyResult =
  | {
      readonly kind: "created";
      readonly key: string;
      readonly prefix: string;
      readonly createdAt: Instant;
    }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" };

export function agentKeys(deps: { readonly keys: AgentKeyStore; readonly minter: KeyMinter }) {
  return {
    list: (workspaceId: WorkspaceId): Promise<readonly AgentSummary[]> =>
      deps.keys.agents(workspaceId),
    /**
     * A new key for one agent: owners only. The old key stops working at once
     * (ADR 0015, B9). Not replayable: the key is never stored (B10).
     */
    async rotate(
      member: { readonly userId: string; readonly role: MemberRole },
      agentId: string,
    ): Promise<NewKeyResult> {
      if (member.role !== "owner") return { kind: "forbidden" };
      if (!UUID.test(agentId)) return { kind: "not_found" };
      const minted = deps.minter.mint();
      const done = await deps.keys.replaceKey(member.userId, agentId, minted);
      return done === null
        ? { kind: "not_found" }
        : { kind: "created", key: minted.key, prefix: minted.prefix, createdAt: done.keyCreatedAt };
    },
  };
}

// --- Sandbox gates ----------------------------------------------------------

export type SandboxAccess = "ok" | "paused" | "removed";

/** Rule 13: a paused or removed sandbox's agents are refused on every route. */
export function sandboxAccess(deps: { readonly sandboxes: SandboxStore; readonly clock: Clock }) {
  return async (workspaceId: WorkspaceId): Promise<SandboxAccess> => {
    const s = await deps.sandboxes.state(workspaceId, utcDayStart(deps.clock.now()));
    if (s === null || s.kind === "live") return "ok";
    return s.status === "paused" ? "paused" : s.status === "removed" ? "removed" : "ok";
  };
}

/** Rule 14, for submitSpendIntent. */
export function dailyLimitFrom(sandboxes: SandboxStore): DailyLimit {
  return {
    async reached(workspaceId, dayStart) {
      const s = await sandboxes.state(workspaceId, dayStart);
      if (s === null || s.kind === "live" || s.dailyLimit === null) return null;
      return s.intentsToday >= s.dailyLimit ? s.dailyLimit : null;
    },
  };
}
