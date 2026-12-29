/**
 * A person's own workspace (ADR 0018, 4.2; ADR 0016 rules 1 to 4, 20 to 24).
 *
 * Every use case checks the role here, before any write (ADR 0018,
 * section 3). The database checks the rules that must never break twice:
 * the audience is fixed after the first settled live payment, and the log
 * is append-only.
 */
import { Money, instant, topUpPosting, type Instant } from "@ase/domain";
import type { Clock } from "../ports";
import type { Member } from "../member/ports";
import type {
  ActivityRow,
  Audience,
  OnboardingAnswer,
  PauseState,
  PersonDirectory,
  PersonMembership,
  PersonProfile,
  WorkspaceInfo,
  WorkspaceStore,
} from "./ports";
import { applySetupLimits, readSetupLimits } from "./setup-limits";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** 08:00 in Lagos is 07:00 UTC: Lagos is UTC+1 all year. */
const MORNING_UTC_MS = 7 * HOUR_MS;

export const PAUSE_FOR = ["1h", "until_morning", "until_resumed"] as const;
export type PauseFor = (typeof PAUSE_FOR)[number];

/**
 * When a pause ends (rule 20): an hour from now, 08:00 Lagos time the next
 * morning, or never (null: until someone resumes). "The next morning" is
 * the next 08:00 still ahead; a pause at 03:00 ends at 08:00 the same day.
 */
export function pauseUntil(choice: PauseFor, now: Instant): Instant | null {
  switch (choice) {
    case "1h":
      return instant(now + HOUR_MS);
    case "until_morning": {
      const today = Math.floor((now - MORNING_UTC_MS) / DAY_MS) * DAY_MS + MORNING_UTC_MS;
      return instant(today + DAY_MS);
    }
    case "until_resumed":
      return null;
  }
}

export interface Me {
  readonly userId: string;
  readonly profile: PersonProfile | null;
  readonly memberships: readonly PersonMembership[];
}

export function getMe(deps: { readonly people: PersonDirectory }) {
  return async (userId: string): Promise<Me> => {
    const [profile, memberships] = await Promise.all([
      deps.people.profile(userId),
      deps.people.memberships(userId),
    ]);
    return { userId, profile, memberships };
  };
}

export interface WorkspaceView {
  readonly info: WorkspaceInfo;
  readonly pause: PauseState;
}

export function getWorkspace(deps: { readonly store: WorkspaceStore; readonly clock: Clock }) {
  return (member: Member): Promise<WorkspaceView> =>
    deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => ({
      info: await tx.info(),
      pause: await tx.pauseState(deps.clock.now()),
    }));
}

const forbidden = { kind: "forbidden" } as const;
type Forbidden = typeof forbidden;
const ownerOnly = (m: Member) => m.role === "owner";

export type UpdateWorkspaceOutcome =
  | { readonly kind: "updated"; readonly view: WorkspaceView }
  | Forbidden
  | { readonly kind: "audience_fixed" };

export function updateWorkspace(deps: { readonly store: WorkspaceStore; readonly clock: Clock }) {
  return async (
    member: Member,
    change: { readonly name?: string | undefined; readonly audience?: Audience | undefined },
  ): Promise<UpdateWorkspaceOutcome> => {
    if (!ownerOnly(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const before = await tx.info();
      if (change.audience !== undefined && change.audience !== before.audience) {
        // Rule 3: only while no live payment has settled. The database
        // trigger checks it again; either refusal answers the same.
        if (before.hasSettledLive) return { kind: "audience_fixed" } as const;
        if (!(await tx.setAudience(change.audience))) return { kind: "audience_fixed" } as const;
      }
      const name = change.name?.trim();
      if (name !== undefined && name !== before.name) await tx.rename(name);
      return {
        kind: "updated",
        view: { info: await tx.info(), pause: await tx.pauseState(deps.clock.now()) },
      } as const;
    });
  };
}

export type OnboardingOutcome =
  | {
      readonly kind: "onboarded";
      readonly view: WorkspaceView;
      /** The limits typed are now an agent's rules. False: no caps given, or no agent yet. */
      readonly limitsApplied: boolean;
    }
  | { readonly kind: "invalid"; readonly field: string; readonly reason: string }
  | Forbidden
  | { readonly kind: "already_onboarded" }
  | { readonly kind: "audience_fixed" };

export function completeOnboarding(deps: {
  readonly store: WorkspaceStore;
  readonly clock: Clock;
}) {
  return async (
    member: Member,
    body: {
      readonly audience: Audience;
      readonly answers: Readonly<Record<string, OnboardingAnswer>>;
    },
  ): Promise<OnboardingOutcome> => {
    if (!ownerOnly(member)) return forbidden;
    const read = readSetupLimits(body.audience, body.answers);
    if (read.kind === "invalid") return read;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      const before = await tx.info();
      if (before.onboardedAt !== null) return { kind: "already_onboarded" } as const;
      if (before.hasSettledLive && before.audience !== null && before.audience !== body.audience) {
        return { kind: "audience_fixed" } as const;
      }
      await tx.onboard(body.audience, body.answers, now);
      const limitsApplied =
        read.kind === "limits" && (await applySetupLimits(tx, member, read.limits, now));
      return {
        kind: "onboarded",
        view: { info: await tx.info(), pause: await tx.pauseState(now) },
        limitsApplied,
      } as const;
    });
  };
}

export type PauseOutcome =
  | { readonly kind: "paused"; readonly pause: PauseState }
  | { readonly kind: "resumed"; readonly pause: PauseState }
  | Forbidden
  | { readonly kind: "not_paused" };

export function pauseWorkspace(deps: { readonly store: WorkspaceStore; readonly clock: Clock }) {
  return async (member: Member, choice: PauseFor): Promise<PauseOutcome> => {
    if (!ownerOnly(member)) return forbidden;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      // A new pause replaces the one in force: the newest event wins.
      await tx.pause(member.userId, pauseUntil(choice, now), now);
      return { kind: "paused", pause: await tx.pauseState(now) } as const;
    });
  };
}

export function resumeWorkspace(deps: { readonly store: WorkspaceStore; readonly clock: Clock }) {
  return async (member: Member): Promise<PauseOutcome> => {
    if (!ownerOnly(member)) return forbidden;
    const now = deps.clock.now();
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      if (!(await tx.pauseState(now)).paused) return { kind: "not_paused" } as const;
      await tx.resume(member.userId, now);
      return { kind: "resumed", pause: await tx.pauseState(now) } as const;
    });
  };
}

/** What every sandbox starts with (migration 0019): N2,000,000.00 in kobo. */
export const SANDBOX_BALANCE = Money.of(200_000_000n, "NGN");

export type RefillOutcome =
  | { readonly kind: "refilled"; readonly added: Money | null; readonly balance: Money }
  | Forbidden
  /** A live workspace's balance only ever comes from real money. */
  | { readonly kind: "not_sandbox" };

/**
 * Brings a sandbox's pretend naira back up to what it started with. It fills
 * to a level instead of adding an amount, and holds the wallet lock, so a
 * double press or a retried request can never add twice.
 */
export function refillSandbox(deps: { readonly store: WorkspaceStore }) {
  return async (member: Member): Promise<RefillOutcome> => {
    if (!ownerOnly(member)) return forbidden;
    return deps.store.inWorkspace(member.workspaceId, member.userId, async (tx) => {
      if ((await tx.info()).mode !== "sandbox") return { kind: "not_sandbox" } as const;
      await tx.wallet.lockWallet();
      const held = await tx.wallet.balance("wallet", "NGN");
      const missing = SANDBOX_BALANCE.minor - held;
      if (missing <= 0n) {
        return { kind: "refilled", added: null, balance: Money.of(held, "NGN") } as const;
      }
      const added = Money.of(missing, "NGN");
      await tx.wallet.post(topUpPosting(added));
      return { kind: "refilled", added, balance: SANDBOX_BALANCE } as const;
    });
  };
}

export interface ActivityEntry {
  readonly seq: bigint;
  readonly at: Instant;
  readonly actor: "person" | "agent" | "system";
  readonly actorName: string | null;
  readonly kind: string;
  readonly summary: string;
  readonly targetId: string | null;
}

const text = (d: Readonly<Record<string, unknown>>, key: string): string | null => {
  const v = d[key];
  return typeof v === "string" && v.length > 0 ? v : null;
};

/** One plain sentence for each kind of event. Unknown kinds read as words. */
export function summarise(row: ActivityRow): string {
  const d = row.details;
  switch (row.action) {
    case "pause": {
      const until = text(d, "until");
      return until === null ? "Paused the agent until resumed" : "Paused the agent";
    }
    case "resume":
      return "Resumed the agent";
    case "add_member":
      return "Added a member";
    case "change_member":
      return "Changed a member's role or limit";
    case "remove_member":
      return "Removed a member";
    case "invite":
      return "Invited someone to the workspace";
    case "accept_invitation":
      return "Accepted an invitation";
    case "revoke_invitation":
      return "Revoked an invitation";
    case "change_ladder":
      return "Changed the approval ladder";
    case "create_key":
      return "Created an API key";
    case "rotate_key":
      return "Rotated an API key";
    case "revoke_key":
      return "Revoked an API key";
    case "upload":
      return "Uploaded a file";
    case "rename_workspace": {
      const to = text(d, "to");
      return to === null ? "Renamed the workspace" : `Renamed the workspace to ${to}`;
    }
    case "onboard":
      return "Finished setting up the workspace";
    case "change_audience":
      return "Changed who the workspace is for";
    default: {
      const words = row.action.replace(/_/g, " ");
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
  }
}

export type ActivityOutcome =
  | {
      readonly kind: "page";
      readonly items: readonly ActivityEntry[];
      readonly next: bigint | null;
    }
  | Forbidden;

export function listActivity(deps: { readonly store: WorkspaceStore }) {
  return async (
    member: Member,
    beforeSeq: bigint | null,
    limit: number,
  ): Promise<ActivityOutcome> => {
    if (member.role !== "owner" && member.role !== "finance_viewer") return forbidden;
    const size = Math.max(1, Math.min(50, Math.trunc(limit)));
    // One extra row says whether there is a next page.
    const rows = await deps.store.inWorkspace(member.workspaceId, member.userId, (tx) =>
      tx.activity(beforeSeq, size + 1),
    );
    const page = rows.slice(0, size);
    const items = page.map((r) => ({
      seq: r.seq,
      at: r.at,
      actor: r.actorKind === "user" ? ("person" as const) : r.actorKind,
      actorName: r.actorName,
      kind: r.action,
      summary: summarise(r),
      targetId: r.subjectId,
    }));
    const last = page[page.length - 1];
    return { kind: "page", items, next: rows.length > size && last ? last.seq : null };
  };
}
