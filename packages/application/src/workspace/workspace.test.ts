/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once, but must keep the ports' async shape. */
import { WorkspaceId, instant, type Instant } from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type { RulesTransaction } from "../rules/ports";
import type { ActivityRow, PauseState, WorkspaceInfo, WorkspaceStore } from "./ports";
import {
  completeOnboarding,
  getMe,
  getWorkspace,
  listActivity,
  pauseUntil,
  pauseWorkspace,
  refillSandbox,
  resumeWorkspace,
  summarise,
  updateWorkspace,
} from "./workspace";

// Wednesday 2 December 2026, 12:00 in Lagos.
const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const WS = WorkspaceId("ws_a");
const clock = { now: () => NOW };
const as = (role: MemberRole): Member => ({ userId: `user_${role}`, workspaceId: WS, role });

interface World {
  info: WorkspaceInfo;
  answers: Record<string, unknown> | null;
  events: { action: "pause" | "resume"; until: Instant | null; at: Instant; by: string }[];
  log: ActivityRow[];
  actors: string[];
  databaseRefusesAudience: boolean;
  walletMinor: bigint;
}

let w: World;

function store(): WorkspaceStore {
  const pauseState = (at: Instant): PauseState => {
    const e = w.events[w.events.length - 1];
    const on = e !== undefined && e.action === "pause" && (e.until === null || e.until > at);
    return {
      paused: on,
      until: on ? (e?.until ?? null) : null,
      since: on ? (e?.at ?? null) : null,
    };
  };
  return {
    async inWorkspace(ws, actor, fn) {
      expect(ws).toBe(WS);
      w.actors.push(actor);
      return fn({
        info: async () => w.info,
        pauseState: async (at) => pauseState(at),
        rename: async (name) => {
          w.info = { ...w.info, name };
        },
        setAudience: async (audience) => {
          if (w.databaseRefusesAudience) return false;
          w.info = { ...w.info, audience };
          return true;
        },
        onboard: async (audience, answers, at) => {
          w.info = { ...w.info, audience, onboardedAt: at };
          w.answers = { ...answers };
        },
        pause: async (by, until, at) => {
          w.events.push({ action: "pause", until, at, by });
        },
        resume: async (by, at) => {
          w.events.push({ action: "resume", until: null, at, by });
        },
        setupAgent: async () => null,
        // Without caps in the answers or an agent, setup never touches the
        // rules; apps/api's workspace test writes them for real.
        rules: {} as RulesTransaction,
        wallet: {
          lockWallet: async () => {},
          balance: async () => w.walletMinor,
          post: async (posting) => {
            for (const leg of posting) if (leg.kind === "wallet") w.walletMinor += leg.amount.minor;
          },
        },
        activity: async (before, limit) =>
          w.log
            .filter((r) => before === null || r.seq < before)
            .sort((a, b) => (a.seq < b.seq ? 1 : -1))
            .slice(0, limit),
      });
    },
  };
}

beforeEach(() => {
  w = {
    info: {
      id: WS,
      name: "Kola Foods",
      audience: null,
      mode: "live",
      onboardedAt: null,
      hasSettledLive: false,
    },
    answers: null,
    events: [],
    log: [],
    actors: [],
    databaseRefusesAudience: false,
    walletMinor: 0n,
  };
});

describe("pauseUntil (rule 20)", () => {
  it("is an hour from now", () => {
    expect(pauseUntil("1h", NOW)).toBe(NOW + 3_600_000);
  });

  it("is 08:00 in Lagos the next morning", () => {
    expect(pauseUntil("until_morning", NOW)).toBe(Date.UTC(2026, 11, 3, 7, 0));
  });

  it("before 08:00 is the same morning; at 08:00 exactly, the next", () => {
    expect(pauseUntil("until_morning", instant(Date.UTC(2026, 11, 2, 2, 0)))).toBe(
      Date.UTC(2026, 11, 2, 7, 0),
    );
    expect(pauseUntil("until_morning", instant(Date.UTC(2026, 11, 2, 7, 0)))).toBe(
      Date.UTC(2026, 11, 3, 7, 0),
    );
  });

  it("is never, until someone resumes", () => {
    expect(pauseUntil("until_resumed", NOW)).toBeNull();
  });
});

describe("getMe and getWorkspace", () => {
  it("answers the person and every workspace they are in", async () => {
    const me = await getMe({
      people: {
        profile: async () => ({ email: "kola@example.com", name: "Kola" }),
        memberships: async () => [
          { workspaceId: WS, workspaceName: "Kola Foods", role: "owner", approvalLimitMinor: null },
        ],
      },
    })("user_owner");
    expect(me.profile?.email).toBe("kola@example.com");
    expect(me.memberships).toHaveLength(1);
  });

  it("any member reads the workspace and whether it is paused", async () => {
    const view = await getWorkspace({ store: store(), clock })(as("developer"));
    expect(view.info.name).toBe("Kola Foods");
    expect(view.pause).toEqual({ paused: false, until: null, since: null });
  });
});

describe("updateWorkspace", () => {
  it("only an owner may change it", async () => {
    for (const role of ["approver", "payer", "finance_viewer", "developer"] as const) {
      expect(await updateWorkspace({ store: store(), clock })(as(role), { name: "X" })).toEqual({
        kind: "forbidden",
      });
    }
    expect(w.info.name).toBe("Kola Foods");
  });

  it("renames, trimmed, acting as the owner", async () => {
    const out = await updateWorkspace({ store: store(), clock })(as("owner"), {
      name: "  Kola Foods Ltd ",
    });
    expect(out.kind).toBe("updated");
    expect(w.info.name).toBe("Kola Foods Ltd");
    expect(w.actors).toEqual(["user_owner"]);
  });

  it("changes the audience until a live payment has settled (rule 3)", async () => {
    w.info = { ...w.info, audience: "founder" };
    const change = updateWorkspace({ store: store(), clock });
    expect((await change(as("owner"), { audience: "business" })).kind).toBe("updated");
    w.info = { ...w.info, hasSettledLive: true };
    expect(await change(as("owner"), { audience: "household" })).toEqual({
      kind: "audience_fixed",
    });
    // The same audience again is no change, so not refused.
    expect((await change(as("owner"), { audience: "business" })).kind).toBe("updated");
  });

  it("answers the same when only the database refuses", async () => {
    w.databaseRefusesAudience = true;
    expect(
      await updateWorkspace({ store: store(), clock })(as("owner"), { audience: "household" }),
    ).toEqual({ kind: "audience_fixed" });
  });
});

describe("completeOnboarding", () => {
  const answers = { team_size: "2-10", pays_in: ["NGN", "USD"], has_agent: true };

  it("sets the audience, the answers and when, once", async () => {
    const onboard = completeOnboarding({ store: store(), clock });
    const out = await onboard(as("owner"), { audience: "founder", answers });
    expect(out).toMatchObject({ kind: "onboarded", limitsApplied: false });
    expect(w.info.audience).toBe("founder");
    expect(w.info.onboardedAt).toBe(NOW);
    expect(w.answers).toEqual(answers);
    expect(await onboard(as("owner"), { audience: "business", answers })).toEqual({
      kind: "already_onboarded",
    });
    expect(w.info.audience).toBe("founder");
  });

  it("stays not set up when a limit can't be read", async () => {
    const out = await completeOnboarding({ store: store(), clock })(as("owner"), {
      audience: "founder",
      answers: { perPaymentCap: "500000", dailyCap: "1000000", quietHours: "late" },
    });
    expect(out).toMatchObject({ kind: "invalid", field: "quietHours" });
    expect(w.info.onboardedAt).toBeNull();
  });

  it("only an owner may", async () => {
    expect(
      await completeOnboarding({ store: store(), clock })(as("payer"), {
        audience: "household",
        answers,
      }),
    ).toEqual({ kind: "forbidden" });
  });
});

describe("pause and resume (rules 20 and 24)", () => {
  it("an owner pauses until the morning, and resumes", async () => {
    const paused = await pauseWorkspace({ store: store(), clock })(as("owner"), "until_morning");
    expect(paused).toEqual({
      kind: "paused",
      pause: { paused: true, until: Date.UTC(2026, 11, 3, 7, 0), since: NOW },
    });
    expect(w.events[0]?.by).toBe("user_owner");
    const resumed = await resumeWorkspace({ store: store(), clock })(as("owner"));
    expect(resumed).toEqual({
      kind: "resumed",
      pause: { paused: false, until: null, since: null },
    });
  });

  it("resuming when not paused writes nothing", async () => {
    expect(await resumeWorkspace({ store: store(), clock })(as("owner"))).toEqual({
      kind: "not_paused",
    });
    expect(w.events).toHaveLength(0);
  });

  it("only an owner may pause or resume", async () => {
    expect(await pauseWorkspace({ store: store(), clock })(as("approver"), "1h")).toEqual({
      kind: "forbidden",
    });
    expect(await resumeWorkspace({ store: store(), clock })(as("approver"))).toEqual({
      kind: "forbidden",
    });
  });
});

describe("refillSandbox", () => {
  const refill = (role: MemberRole) => refillSandbox({ store: store() })(as(role));

  it("fills back up to the starting balance, and a second press adds nothing", async () => {
    w.info = { ...w.info, mode: "sandbox" };
    w.walletMinor = 1_500n;
    const first = await refill("owner");
    expect(first.kind === "refilled" && first.added?.minor).toBe(199_998_500n);
    const second = await refill("owner");
    expect(second.kind === "refilled" && second.added).toBeNull();
    expect(w.walletMinor).toBe(200_000_000n);
  });

  it("never touches a live workspace, and only an owner may do it", async () => {
    w.info = { ...w.info, mode: "live" };
    w.walletMinor = 0n;
    expect(await refill("owner")).toEqual({ kind: "not_sandbox" });
    w.info = { ...w.info, mode: "sandbox" };
    expect(await refill("approver")).toEqual({ kind: "forbidden" });
    expect(w.walletMinor).toBe(0n);
  });
});

describe("listActivity", () => {
  const row = (seq: number, action: string, details = {}): ActivityRow => ({
    seq: BigInt(seq),
    at: instant(NOW - seq),
    actorKind: "user",
    actorId: "user_owner",
    actorName: "Kola",
    action,
    subjectId: null,
    details,
  });

  it("owners and finance viewers read it, newest first, in pages", async () => {
    w.log = Array.from({ length: 5 }, (_, i) => row(i + 1, "invite"));
    const list = listActivity({ store: store() });
    const first = await list(as("finance_viewer"), null, 2);
    if (first.kind !== "page") throw new Error("expected a page");
    expect(first.items.map((i) => i.seq)).toEqual([5n, 4n]);
    expect(first.next).toBe(4n);
    expect(first.items[0]).toMatchObject({ actor: "person", actorName: "Kola", kind: "invite" });
    const last = await list(as("owner"), 2n, 2);
    if (last.kind !== "page") throw new Error("expected a page");
    expect(last.items.map((i) => i.seq)).toEqual([1n]);
    expect(last.next).toBeNull();
  });

  it("other roles may not", async () => {
    for (const role of ["approver", "payer", "developer"] as const) {
      expect(await listActivity({ store: store() })(as(role), null, 50)).toEqual({
        kind: "forbidden",
      });
    }
  });

  it("says each event in plain words", () => {
    expect(summarise(row(1, "pause"))).toBe("Paused the agent until resumed");
    expect(summarise(row(1, "pause", { until: "2026-12-03T07:00:00Z" }))).toBe("Paused the agent");
    expect(summarise(row(1, "rename_workspace", { to: "Kola Ltd" }))).toBe(
      "Renamed the workspace to Kola Ltd",
    );
    expect(summarise(row(1, "something_new"))).toBe("Something new");
  });
});
