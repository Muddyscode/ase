/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once, but must keep the ports' async shape. */
import {
  AgentId,
  MandateId,
  Money,
  WorkspaceId,
  createMandate,
  instant,
  type ApprovalLadder,
  type Mandate,
} from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type { MandateRecord, RulesStore } from "./ports";
import { getLadder, listMandates, putLadder, putMandate, type MandateChange } from "./rules";

const WS = WorkspaceId("ws_a");
const AGENT = AgentId("agent_1");
const T0 = instant(Date.UTC(2026, 10, 1));
const NOW = instant(Date.UTC(2026, 11, 2, 11, 0));
const clock = { now: () => NOW };
const as = (role: MemberRole): Member => ({ userId: `user_${role}`, workspaceId: WS, role });
const ngn = (minor: bigint) => Money.of(minor, "NGN");

function first(): Mandate {
  return createMandate({
    id: MandateId("m1"),
    workspaceId: WS,
    agentId: AGENT,
    version: 1,
    purpose: "Fuel for the generators",
    currency: "NGN",
    period: "week",
    periodBudget: ngn(20_000_000n),
    singlePaymentCap: ngn(500_000n),
    approvalThreshold: ngn(400_000n),
    payees: { transfer: { payeeIds: [], tags: ["fuel"] } },
    maxRequestsPerHour: 10,
    timeWindow: null,
    activeFrom: T0,
    revokedAt: null,
  });
}

let ladders: ApprovalLadder[];
let versions: MandateRecord[];

function store(): RulesStore {
  return {
    async inWorkspace(_ws, _actor, fn) {
      return fn({
        ladder: async () => ladders[ladders.length - 1]!,
        addLadder: async (version, settings) => {
          const l = {
            ...settings,
            version,
            nightStarts: "22:00",
            nightEnds: "06:00",
            createdAt: NOW,
          };
          ladders.push(l);
          return l;
        },
        mandates: async () => [
          { agentId: AGENT, agentName: "Fuel agent", versions: [...versions].reverse() },
        ],
        mandateById: async (id) => versions.find((v) => v.mandate.id === id) ?? null,
        newestVersion: async (_agent, currency) =>
          Math.max(
            0,
            ...versions
              .filter((v) => v.mandate.currency === currency)
              .map((v) => v.mandate.version),
          ),
        newestOverall: async () => {
          const last = versions.reduce<MandateRecord | null>(
            (a, v) => (a === null || v.mandate.version > a.mandate.version ? v : a),
            null,
          );
          return last === null
            ? null
            : { version: last.mandate.version, activeFrom: last.mandate.activeFrom };
        },
        addMandate: async (next, allowNight) => {
          const r = {
            mandate: { ...next, id: MandateId(`m${next.version}`) },
            allowNight,
            createdAt: NOW,
          };
          versions.push(r);
          return r;
        },
      });
    },
  };
}

const change: MandateChange = {
  purpose: "Fuel and power",
  period: "month",
  currency: "NGN",
  budgetMinor: 50_000_000n,
  singleCapMinor: 1_000_000n,
  approvalThresholdMinor: 0n,
  maxRequestsPerHour: 20,
  allowNight: true,
};

beforeEach(() => {
  ladders = [
    {
      version: 1,
      singleApproverMax: ngn(500_000_000n),
      timezone: "Africa/Lagos",
      bankChangeHoldHours: 24,
      nightStarts: "22:00",
      nightEnds: "06:00",
      createdAt: T0,
    },
  ];
  versions = [{ mandate: first(), allowNight: false, createdAt: T0 }];
});

describe("the ladder", () => {
  it("any member reads it; an owner writes the next version", async () => {
    expect((await getLadder({ store: store() })(as("developer"))).version).toBe(1);
    const out = await putLadder({ store: store() })(as("owner"), {
      singleApproverMaxMinor: 300_000_000n,
      timezone: "Africa/Lagos",
      bankChangeHoldHours: 48,
    });
    expect(out).toMatchObject({ kind: "saved", ladder: { version: 2, bankChangeHoldHours: 48 } });
    expect(ladders).toHaveLength(2);
  });

  it("refuses anyone but an owner, and settings out of bounds", async () => {
    const put = putLadder({ store: store() });
    const body = { singleApproverMaxMinor: 1n, timezone: "Africa/Lagos", bankChangeHoldHours: 24 };
    expect((await put(as("approver"), body)).kind).toBe("forbidden");
    expect(await put(as("owner"), { ...body, bankChangeHoldHours: 12 })).toMatchObject({
      kind: "invalid",
      field: "bankChangeHoldHours",
    });
    expect(await put(as("owner"), { ...body, timezone: "Nowhere/Town" })).toMatchObject({
      kind: "invalid",
      field: "timezone",
    });
    expect(ladders).toHaveLength(1);
  });
});

describe("mandates", () => {
  it("everyone but developers reads them", async () => {
    const list = listMandates({ store: store() });
    expect((await list(as("finance_viewer"))).kind).toBe("listed");
    expect((await list(as("developer"))).kind).toBe("forbidden");
  });

  it("an owner saves the next version; payee rules carry over", async () => {
    const out = await putMandate({ store: store(), clock })(as("owner"), "m1", change);
    expect(out.kind).toBe("saved");
    if (out.kind !== "saved") return;
    expect(out.record.allowNight).toBe(true);
    expect(out.record.mandate).toMatchObject({
      version: 2,
      purpose: "Fuel and power",
      period: "month",
      activeFrom: NOW,
      payees: { transfer: { tags: ["fuel"] } },
    });
  });

  it("refuses an old version, a revoked mandate, an unknown id and bad amounts", async () => {
    const put = putMandate({ store: store(), clock });
    await put(as("owner"), "m1", change);
    expect(await put(as("owner"), "m1", change)).toEqual({ kind: "stale", newestVersion: 2 });
    expect((await put(as("owner"), "nope", change)).kind).toBe("not_found");
    expect(await put(as("owner"), "m2", { ...change, singleCapMinor: 60_000_000n })).toMatchObject({
      kind: "invalid",
      field: "singlePaymentCap",
    });
    versions[1] = {
      ...versions[1]!,
      mandate: { ...versions[1]!.mandate, revokedAt: NOW },
    };
    expect((await put(as("owner"), "m2", change)).kind).toBe("revoked");
    expect((await put(as("approver"), "m2", change)).kind).toBe("forbidden");
  });

  it("keeps one rule set per currency: each edits on its own, numbers count across both", async () => {
    // A dollar rule set, version 2, that starts later than the naira one.
    const later = instant(NOW + 3_600_000);
    versions.push({
      mandate: {
        ...first(),
        id: MandateId("usd2"),
        version: 2,
        currency: "USD",
        periodBudget: Money.of(100_000n, "USD"),
        singlePaymentCap: Money.of(50_000n, "USD"),
        approvalThreshold: Money.of(10_000n, "USD"),
        payees: {},
        activeFrom: later,
      },
      allowNight: false,
      createdAt: NOW,
    });
    const put = putMandate({ store: store(), clock });
    // m1 is still the newest naira version, so it is not stale. It starts now:
    // the later dollar schedule does not hold a naira change back (0039).
    const out = await put(as("owner"), "m1", change);
    expect(out).toMatchObject({
      kind: "saved",
      record: { mandate: { version: 3, currency: "NGN", activeFrom: instant(NOW) } },
    });
    // A rule set keeps its currency.
    const usd = { ...change, currency: "USD" as const };
    expect(await put(as("owner"), "m3", usd)).toMatchObject({ kind: "invalid", field: "currency" });
    expect(await put(as("owner"), "usd2", change)).toMatchObject({
      kind: "invalid",
      field: "currency",
    });
  });
});
