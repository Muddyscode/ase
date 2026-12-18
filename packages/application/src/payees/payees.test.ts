import { PayeeId, WorkspaceId, instant, type Instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type { AccountNameCheck, NewBankPayee, PayeeRecord, PayeesStore } from "./ports";
import { addWorkspacePayee, changeWorkspacePayee, listWorkspacePayees } from "./payees";

const WS = WorkspaceId("ws_a");
const as = (role: MemberRole): Member => ({ userId: "u1", workspaceId: WS, role });
const HOUR = 3_600_000;
const NOW = instant(Date.UTC(2026, 11, 18, 12));

/** A workspace's payees in memory, with the database's rules on replacing. */
type Row = { -readonly [K in keyof PayeeRecord]: PayeeRecord[K] } & { accountNumber: string };

function memory(holdHours = 24) {
  const rows: Row[] = [];
  let n = 0;
  const store: PayeesStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        live: () => Promise.resolve(rows.filter((r) => r.status !== "disabled").reverse()),
        one: (id) => Promise.resolve(rows.find((r) => r.id === id) ?? null),
        sameDetails: (id, bank, account) =>
          Promise.resolve(
            rows.some((r) => r.id === id && r.bankCode === bank && r.accountNumber === account),
          ),
        bankChangeHoldHours: () => Promise.resolve(holdHours),
        add: (p: NewBankPayee) => {
          const clash = rows.some(
            (r) =>
              (r.status !== "disabled" &&
                r.bankCode === p.bankCode &&
                r.accountNumber === p.accountNumber) ||
              (p.replaces !== null && r.replacesPayeeId === p.replaces),
          );
          if (clash) return Promise.resolve({ kind: "duplicate" as const });
          if (p.replaces !== null) {
            const old = rows.find((r) => r.id === p.replaces);
            if (old !== undefined) old.status = "disabled";
          }
          const payee: Row = {
            id: PayeeId(`p${++n}`),
            label: p.label,
            bankCode: p.bankCode,
            accountNumber: p.accountNumber,
            accountLast4: p.accountNumber.slice(-4),
            verifiedName: p.verifiedName,
            status: "cooling_off" as const,
            activeFrom: instant(NOW + 24 * HOUR),
            createdAt: NOW,
            replacesPayeeId: p.replaces,
          };
          rows.push(payee);
          return Promise.resolve({ kind: "added" as const, payee });
        },
      }),
  };
  return { store, rows };
}

const names = (map: Record<string, string | Error | null>): AccountNameCheck => ({
  resolve: (_bank, account) => {
    const found = map[account] ?? null;
    if (found instanceof Error) return Promise.reject(found);
    return Promise.resolve(found === null ? null : { accountName: found });
  },
});

const clockAt = (t: Instant) => ({ now: () => t });

describe("payees for people", () => {
  it("lets only owners and payers list, add and change payees", async () => {
    const m = memory();
    const deps = { store: m.store, clock: clockAt(NOW), nameCheck: names({}) };
    for (const role of ["approver", "finance_viewer", "developer"] as const) {
      expect(await listWorkspacePayees(deps)(as(role))).toEqual({ kind: "forbidden" });
      expect(
        await addWorkspacePayee(deps)(as(role), {
          name: "Tunde",
          bankCode: "058",
          accountNumber: "0123456789",
        }),
      ).toEqual({ kind: "forbidden" });
      expect(
        await changeWorkspacePayee(deps)(as(role), PayeeId("p1"), {
          bankCode: "058",
          accountNumber: "0123456789",
        }),
      ).toEqual({ kind: "forbidden" });
    }
    expect((await listWorkspacePayees(deps)(as("payer"))).kind).toBe("ok");
  });

  it("adds a payee with the name the bank returned", async () => {
    const m = memory();
    const deps = {
      store: m.store,
      clock: clockAt(NOW),
      nameCheck: names({ "0123456789": "  TUNDE BAKARE  " }),
    };
    const out = await addWorkspacePayee(deps)(as("payer"), {
      name: "  Tunde (rider) ",
      bankCode: "058",
      accountNumber: "0123456789",
    });
    expect(out.kind).toBe("saved");
    if (out.kind !== "saved") return;
    expect(out.payee.payee).toMatchObject({
      label: "Tunde (rider)",
      verifiedName: "TUNDE BAKARE",
      accountLast4: "6789",
      replacesPayeeId: null,
    });
    expect(out.payee.holdUntil).toBeNull();
    expect(m.rows[0]?.accountNumber).toBe("0123456789");
  });

  it("saves nothing when the bank finds no account or cannot be asked", async () => {
    const m = memory();
    const deps = {
      store: m.store,
      clock: clockAt(NOW),
      nameCheck: names({ "1111111111": null, "2222222222": new Error("timeout") }),
    };
    const add = addWorkspacePayee(deps);
    expect(
      await add(as("owner"), { name: "A", bankCode: "058", accountNumber: "1111111111" }),
    ).toEqual({ kind: "no_such_account" });
    expect(
      await add(as("owner"), { name: "B", bankCode: "058", accountNumber: "2222222222" }),
    ).toEqual({ kind: "name_check_unavailable" });
    expect(m.rows).toHaveLength(0);
  });

  it("refuses a bad name or bad bank details before asking the bank", async () => {
    let asked = 0;
    const deps = {
      store: memory().store,
      clock: clockAt(NOW),
      nameCheck: {
        resolve: () => {
          asked++;
          return Promise.resolve({ accountName: "X" });
        },
      },
    };
    const add = addWorkspacePayee(deps);
    expect(
      await add(as("owner"), { name: " ", bankCode: "058", accountNumber: "0123456789" }),
    ).toMatchObject({ kind: "invalid", field: "label" });
    expect(
      await add(as("owner"), { name: "A", bankCode: "5", accountNumber: "0123456789" }),
    ).toMatchObject({ kind: "invalid", field: "bankCode" });
    expect(asked).toBe(0);
  });

  it("refuses an account that is already a live payee", async () => {
    const deps = {
      store: memory().store,
      clock: clockAt(NOW),
      nameCheck: names({ "0123456789": "TUNDE" }),
    };
    const add = addWorkspacePayee(deps);
    const body = { name: "Tunde", bankCode: "058", accountNumber: "0123456789" };
    expect((await add(as("owner"), body)).kind).toBe("saved");
    expect(await add(as("owner"), { ...body, name: "Again" })).toEqual({ kind: "duplicate" });
  });

  it("replaces bank details, keeps the name and starts the hold", async () => {
    const m = memory(48);
    const nameCheck = names({ "0123456789": "TUNDE", "9876543210": "TUNDE B" });
    const deps = { store: m.store, clock: clockAt(NOW), nameCheck };
    await addWorkspacePayee(deps)(as("owner"), {
      name: "Tunde",
      bankCode: "058",
      accountNumber: "0123456789",
    });
    const changed = await changeWorkspacePayee(deps)(as("payer"), PayeeId("p1"), {
      bankCode: "044",
      accountNumber: "9876543210",
    });
    expect(changed.kind).toBe("saved");
    if (changed.kind !== "saved") return;
    expect(changed.payee.payee).toMatchObject({
      id: "p2",
      label: "Tunde",
      verifiedName: "TUNDE B",
      replacesPayeeId: "p1",
    });
    expect(changed.payee.holdUntil).toBe(NOW + 48 * HOUR);

    const listed = await listWorkspacePayees(deps)(as("owner"));
    expect(listed.kind === "ok" && listed.payees.map((p) => p.payee.id)).toEqual(["p2"]);

    // Once the hold has passed, the list shows none.
    const later = await listWorkspacePayees({ ...deps, clock: clockAt(instant(NOW + 48 * HOUR)) })(
      as("owner"),
    );
    expect(later.kind === "ok" && later.payees[0]?.holdUntil).toBeNull();
  });

  it("changes the name only together with new details", async () => {
    const m = memory();
    const deps = {
      store: m.store,
      clock: clockAt(NOW),
      nameCheck: names({ "0123456789": "T", "9876543210": "T2" }),
    };
    await addWorkspacePayee(deps)(as("owner"), {
      name: "Tunde",
      bankCode: "058",
      accountNumber: "0123456789",
    });
    const change = changeWorkspacePayee(deps);
    expect(await change(as("owner"), PayeeId("p1"), { name: "T. Bakare" })).toEqual({
      kind: "name_only",
    });
    expect(
      await change(as("owner"), PayeeId("p1"), {
        name: "T. Bakare",
        bankCode: "058",
        accountNumber: "0123456789",
      }),
    ).toEqual({ kind: "same_details" });
    const out = await change(as("owner"), PayeeId("p1"), {
      name: "T. Bakare",
      bankCode: "044",
      accountNumber: "9876543210",
    });
    expect(out.kind === "saved" && out.payee.payee.label).toBe("T. Bakare");
  });

  it("refuses an unknown payee and details that were already replaced", async () => {
    const m = memory();
    const deps = {
      store: m.store,
      clock: clockAt(NOW),
      nameCheck: names({ "0123456789": "T", "9876543210": "T2", "5555555555": "T3" }),
    };
    const change = changeWorkspacePayee(deps);
    expect(
      await change(as("owner"), PayeeId("nope"), { bankCode: "044", accountNumber: "9876543210" }),
    ).toEqual({ kind: "not_found" });
    await addWorkspacePayee(deps)(as("owner"), {
      name: "Tunde",
      bankCode: "058",
      accountNumber: "0123456789",
    });
    await change(as("owner"), PayeeId("p1"), { bankCode: "044", accountNumber: "9876543210" });
    expect(
      await change(as("owner"), PayeeId("p1"), { bankCode: "044", accountNumber: "5555555555" }),
    ).toEqual({ kind: "replaced" });
  });
});
