/**
 * The console API (ADR 0018, 4.10; ADR 0016 rules 44 to 48). Operators
 * only, from the separate console app. A session needs the authenticator
 * code as well as the email link (aal2), ends after 8 hours, or after 30
 * minutes without a request; every request moves it on (rule 46). Every
 * write records who did what, in the same transaction (rule 47).
 */
import { instant, type Instant } from "@ase/domain";
import { lagosDayStart } from "../intents/key-limits";
import type { Clock } from "../ports";
import type { KeyRequestState } from "../developers/ports";
import type { Identity } from "../platform/ports";
import type { Audience } from "../workspace/ports";
import type {
  ConsoleCursor,
  ConsoleKeyRequest,
  ConsolePaymentStage,
  ConsolePlan,
  ConsoleStore,
  ConsoleWrite,
} from "./ports";

export const CONSOLE_SESSION_HOURS = 8;
export const CONSOLE_IDLE_MINUTES = 30;
export const CONSOLE_PAGE_MAX = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function startConsoleSession(store: ConsoleStore) {
  return async (
    identity: Identity,
  ): Promise<
    | { readonly kind: "needs_aal2" }
    | { readonly kind: "forbidden" }
    | { readonly kind: "started"; readonly sessionId: string; readonly expiresAt: Instant }
  > => {
    if (identity.aal !== "aal2") return { kind: "needs_aal2" };
    const session = await store.startSession(identity.userId, "aal2");
    if (session === null) return { kind: "forbidden" };
    return {
      kind: "started",
      sessionId: session.id,
      expiresAt: instant(session.startedAt + CONSOLE_SESSION_HOURS * 60 * 60 * 1000),
    };
  };
}

/** Every console request but the first: the session must still be live. */
export function openConsole(store: ConsoleStore) {
  return async (
    identity: Identity,
    sessionId: string | undefined,
  ): Promise<
    | { readonly kind: "needs_aal2" }
    | { readonly kind: "signed_out" }
    | { readonly kind: "open"; readonly operatorId: string; readonly sessionId: string }
  > => {
    if (identity.aal !== "aal2") return { kind: "needs_aal2" };
    if (sessionId === undefined || !UUID.test(sessionId)) return { kind: "signed_out" };
    const live = await store.touchSession(sessionId.toLowerCase(), identity.userId);
    if (!live) return { kind: "signed_out" };
    return { kind: "open", operatorId: identity.userId, sessionId: sessionId.toLowerCase() };
  };
}

export function endConsoleSession(store: ConsoleStore) {
  return (operatorId: string, sessionId: string): Promise<boolean> =>
    store.endSession(sessionId, operatorId);
}

export function consoleOverview(deps: { store: ConsoleStore; clock: Clock }) {
  return (operatorId: string) => deps.store.overview(operatorId, lagosDayStart(deps.clock.now()));
}

/** One more row than asked says whether there is a next page. */
async function paged<T extends { readonly id: string }>(
  limit: number,
  read: (size: number) => Promise<readonly T[]>,
  at: (item: T) => Instant,
): Promise<{ items: readonly T[]; next: ConsoleCursor<string> | null }> {
  const size = Math.min(Math.max(Math.trunc(limit), 1), CONSOLE_PAGE_MAX);
  const rows = await read(size + 1);
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return {
    items,
    next: rows.length > size && last !== undefined ? { at: at(last), id: last.id } : null,
  };
}

export function consoleWorkspaces(store: ConsoleStore) {
  return (operatorId: string, before: ConsoleCursor<string> | null, limit: number) =>
    paged(
      limit,
      (n) => store.workspaces(operatorId, null, before, n),
      (w) => w.createdAt,
    );
}

export function consoleWorkspace(store: ConsoleStore) {
  return async (operatorId: string, id: string) => {
    if (!UUID.test(id)) return null;
    const [one] = await store.workspaces(operatorId, id.toLowerCase(), null, 1);
    return one ?? null;
  };
}

export function setConsoleAudience(store: ConsoleStore) {
  return (operatorId: string, workspaceId: string, audience: Audience, reason: string) =>
    UUID.test(workspaceId)
      ? store.setAudience(operatorId, workspaceId.toLowerCase(), audience, reason.trim())
      : Promise.resolve<ConsoleWrite>({ kind: "not_found" });
}

export function consoleKeyRequests(store: ConsoleStore) {
  return (
    operatorId: string,
    status: KeyRequestState | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ) =>
    paged(
      limit,
      (n) => store.keyRequests(operatorId, status, before, n),
      (r) => r.createdAt,
    );
}

/**
 * Approving never makes a key: an owner or developer of the workspace makes
 * it in the app and sees it once (unit 26), so the console never sees one.
 * A request from the public page needs the workspace it is for.
 */
export function decideConsoleKeyRequest(store: ConsoleStore) {
  return async (
    operatorId: string,
    id: string,
    decision:
      | {
          readonly approve: true;
          readonly workspaceId: string | null;
          readonly note: string | null;
        }
      | { readonly approve: false; readonly reason: string },
  ): Promise<
    | Exclude<ConsoleWrite, { kind: "done" }>
    | { readonly kind: "decided"; readonly request: ConsoleKeyRequest }
  > => {
    if (!UUID.test(id)) return { kind: "not_found" };
    const requestId = id.toLowerCase();
    const out = decision.approve
      ? await store.decideKeyRequest(
          operatorId,
          requestId,
          true,
          decision.workspaceId,
          decision.note?.trim() ?? null,
        )
      : await store.decideKeyRequest(operatorId, requestId, false, null, decision.reason.trim());
    if (out.kind !== "done") return out;
    const request = await store.keyRequest(operatorId, requestId);
    if (request === null) throw new Error(`key request ${requestId} vanished`);
    return { kind: "decided", request };
  };
}

export function consolePlans(store: ConsoleStore) {
  return () => store.plans();
}

export function setConsolePlan(store: ConsoleStore) {
  return async (
    operatorId: string,
    plan: ConsolePlan,
    reason: string,
  ): Promise<Exclude<ConsoleWrite, { kind: "done" }> | { kind: "set"; plan: ConsolePlan }> => {
    const out = await store.setPlan(operatorId, plan, reason.trim());
    if (out.kind !== "done") return out;
    const saved = (await store.plans()).find((p) => p.audience === plan.audience);
    if (saved === undefined) throw new Error(`plan ${plan.audience} vanished`);
    return { kind: "set", plan: saved };
  };
}

export function consoleApiRequests(store: ConsoleStore) {
  return (
    operatorId: string,
    workspaceId: string | null,
    before: ConsoleCursor<string> | null,
    limit: number,
  ) =>
    paged(
      limit,
      (n) => store.apiRequests(operatorId, workspaceId, before, n),
      (r) => r.at,
    );
}

export function consoleActions(store: ConsoleStore) {
  return (operatorId: string, before: ConsoleCursor<string> | null, limit: number) =>
    paged(
      limit,
      (n) => store.actions(operatorId, before, n),
      (a) => a.at,
    );
}

/** How far back the console counts payments (screen 58). */
export const CONSOLE_PAYMENT_DAYS = [1, 7, 30] as const;
export type ConsolePaymentDays = (typeof CONSOLE_PAYMENT_DAYS)[number];

/** A reason to open one payment: long enough to say why (Michael, 21 Dec). */
export const OPEN_PAYMENT_REASON = { min: 10, max: 500 } as const;

export function consolePaymentCounts(deps: { store: ConsoleStore; clock: Clock }) {
  return (operatorId: string, days: ConsolePaymentDays) =>
    deps.store.paymentCounts(operatorId, instant(deps.clock.now() - days * 24 * 60 * 60 * 1000));
}

export function consolePayments(store: ConsoleStore) {
  return (
    operatorId: string,
    filter: { readonly workspaceId: string | null; readonly stage: ConsolePaymentStage | null },
    before: ConsoleCursor<string> | null,
    limit: number,
  ) => {
    if (filter.workspaceId !== null && !UUID.test(filter.workspaceId)) {
      return Promise.resolve({ items: [], next: null });
    }
    return paged(
      limit,
      (n) =>
        store.payments(
          operatorId,
          filter.workspaceId?.toLowerCase() ?? null,
          filter.stage,
          before,
          n,
        ),
      (p) => p.createdAt,
    );
  };
}

/**
 * Opening a payment shows its amount and who is paid, so the operator says
 * why first. The database keeps the reason with the operator's name before
 * it answers; a short reason opens nothing.
 */
export function openConsolePayment(store: ConsoleStore) {
  return (operatorId: string, id: string, reason: string) => {
    const why = reason.trim();
    if (!UUID.test(id)) return Promise.resolve({ kind: "not_found" } as const);
    if (why.length < OPEN_PAYMENT_REASON.min || why.length > OPEN_PAYMENT_REASON.max) {
      return Promise.resolve({
        kind: "invalid",
        message: `Say why you are opening this payment, in ${OPEN_PAYMENT_REASON.min} to ${OPEN_PAYMENT_REASON.max} characters.`,
      } as const);
    }
    return store.openPayment(operatorId, id.toLowerCase(), why);
  };
}
