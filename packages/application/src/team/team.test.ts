/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once, but must keep the ports' async shape. */
import { WorkspaceId, instant } from "@ase/domain";
import { beforeEach, describe, expect, it } from "vitest";
import type { Member, MemberRole } from "../member/ports";
import type { Audience, PersonDirectory } from "../workspace/ports";
import type { InvitationAcceptor, OpenInvitation, TeamMember, TeamStore } from "./ports";
import {
  acceptInvitation,
  changeMember,
  householdShapeOk,
  invite,
  listInvitations,
  listMembers,
  removeMember,
  revokeInvitation,
} from "./team";

const WS = WorkspaceId("ws_a");
const T = instant(Date.UTC(2026, 11, 2, 11, 0));
const as = (role: MemberRole, userId = `user_${role}`): Member => ({
  userId,
  workspaceId: WS,
  role,
});
const person = (userId: string, role: MemberRole, limit: bigint | null = null): TeamMember => ({
  userId,
  name: userId,
  email: `${userId}@example.com`,
  role,
  approvalLimitMinor: limit,
  joinedAt: T,
});

let audience: Audience | null;
let members: TeamMember[];
let invitations: (OpenInvitation & { revoked: boolean })[];

function store(): TeamStore {
  return {
    async inWorkspace(_ws, _actor, fn) {
      return fn({
        audience: async () => audience,
        members: async () => members,
        changeMember: async (userId, role, limit) => {
          members = members.map((m) =>
            m.userId === userId ? { ...m, role, approvalLimitMinor: limit } : m,
          );
        },
        removeMember: async (userId) => {
          members = members.filter((m) => m.userId !== userId);
        },
        openInvitations: async () => invitations.filter((i) => !i.revoked),
        revokeOpenFor: async (email) => {
          invitations = invitations.map((i) => (i.email === email ? { ...i, revoked: true } : i));
        },
        invite: async (n) => {
          const inv = {
            id: `inv_${invitations.length + 1}`,
            email: n.email,
            role: n.role,
            approvalLimitMinor: n.approvalLimitMinor,
            invitedBy: n.invitedBy,
            createdAt: T,
            expiresAt: instant(T + 7 * 86_400_000),
            revoked: false,
          };
          invitations.push(inv);
          return inv;
        },
        revokeInvitation: async (id) => {
          const found = invitations.find((i) => i.id === id && !i.revoked);
          if (found === undefined) return false;
          found.revoked = true;
          return true;
        },
      });
    },
  };
}

const tokens = { issue: () => ({ token: "t".repeat(43), hash: "a".repeat(64) }) };

beforeEach(() => {
  audience = "business";
  members = [
    person("user_owner", "owner"),
    person("user_approver", "approver", 500_000_000n),
    person("user_payer", "payer"),
  ];
  invitations = [];
});

describe("householdShapeOk", () => {
  it("holds a household to one owner and one approver, and nothing else", () => {
    expect(householdShapeOk("household", ["owner", "approver"])).toBe(true);
    expect(householdShapeOk("household", ["owner", "owner"])).toBe(false);
    expect(householdShapeOk("household", ["owner", "approver", "approver"])).toBe(false);
    expect(householdShapeOk("household", ["owner", "payer"])).toBe(false);
    expect(householdShapeOk("business", ["owner", "payer", "payer"])).toBe(true);
    expect(householdShapeOk(null, ["owner", "developer"])).toBe(true);
  });
});

describe("listMembers", () => {
  it("shows emails to owners only", async () => {
    const owner = await listMembers({ store: store() })(as("owner"));
    expect(owner.members[0]?.email).toBe("user_owner@example.com");
    const payer = await listMembers({ store: store() })(as("payer"));
    expect(payer.members.every((m) => m.email === null)).toBe(true);
    expect(payer.members).toHaveLength(3);
  });
});

describe("changeMember", () => {
  const change = changeMember({ store: store() });

  it("lets an owner change a role and limit", async () => {
    const out = await change(as("owner"), "user_payer", {
      role: "approver",
      approvalLimitMinor: 100_000n,
    });
    expect(out).toMatchObject({ kind: "changed", member: { role: "approver" } });
    expect(members.find((m) => m.userId === "user_payer")?.approvalLimitMinor).toBe(100_000n);
  });

  it("drops the limit when the role is not approver", async () => {
    await change(as("owner"), "user_approver", { role: "payer", approvalLimitMinor: 5n });
    expect(members.find((m) => m.userId === "user_approver")?.approvalLimitMinor).toBeNull();
  });

  it("refuses anyone but an owner, an unknown person, and the last owner", async () => {
    expect(
      (await change(as("approver"), "user_payer", { role: "owner", approvalLimitMinor: null }))
        .kind,
    ).toBe("forbidden");
    expect(
      (await change(as("owner"), "nobody", { role: "payer", approvalLimitMinor: null })).kind,
    ).toBe("not_found");
    expect(
      (await change(as("owner"), "user_owner", { role: "payer", approvalLimitMinor: null })).kind,
    ).toBe("last_owner");
  });

  it("lets the last owner step down once there is another owner", async () => {
    await change(as("owner"), "user_payer", { role: "owner", approvalLimitMinor: null });
    expect(
      (await change(as("owner"), "user_owner", { role: "payer", approvalLimitMinor: null })).kind,
    ).toBe("changed");
  });

  it("keeps a household to its shape", async () => {
    audience = "household";
    members = [person("user_owner", "owner"), person("user_approver", "approver", 1n)];
    expect(
      (await change(as("owner"), "user_approver", { role: "payer", approvalLimitMinor: null }))
        .kind,
    ).toBe("household_shape");
  });
});

describe("removeMember", () => {
  const remove = removeMember({ store: store() });

  it("removes a member, but never the last owner", async () => {
    expect((await remove(as("owner"), "user_payer")).kind).toBe("removed");
    expect(members).toHaveLength(2);
    expect((await remove(as("owner"), "user_owner")).kind).toBe("last_owner");
    expect((await remove(as("owner"), "nobody")).kind).toBe("not_found");
    expect((await remove(as("approver"), "user_owner")).kind).toBe("forbidden");
  });
});

describe("invitations", () => {
  const inviteNow = invite({ store: store(), tokens });

  it("invites by email, lower-cased, and answers the token once", async () => {
    const out = await inviteNow(as("owner"), {
      email: " New@Example.com ",
      role: "approver",
      approvalLimitMinor: 1_000n,
    });
    expect(out).toMatchObject({
      kind: "invited",
      token: "t".repeat(43),
      invitation: { email: "new@example.com", role: "approver", approvalLimitMinor: 1_000n },
    });
  });

  it("revokes the open invitation to the same email first", async () => {
    await inviteNow(as("owner"), {
      email: "a@example.com",
      role: "payer",
      approvalLimitMinor: null,
    });
    await inviteNow(as("owner"), {
      email: "a@example.com",
      role: "developer",
      approvalLimitMinor: null,
    });
    const open = await listInvitations({ store: store() })(as("owner"));
    expect(open).toMatchObject({ kind: "listed", items: [{ role: "developer" }] });
  });

  it("refuses someone already in the team, and a household's third person", async () => {
    expect(
      (
        await inviteNow(as("owner"), {
          email: "user_payer@example.com",
          role: "payer",
          approvalLimitMinor: null,
        })
      ).kind,
    ).toBe("already_member");
    audience = "household";
    members = [person("user_owner", "owner")];
    expect(
      (
        await inviteNow(as("owner"), {
          email: "b@example.com",
          role: "approver",
          approvalLimitMinor: 1n,
        })
      ).kind,
    ).toBe("invited");
    expect(
      (
        await inviteNow(as("owner"), {
          email: "c@example.com",
          role: "approver",
          approvalLimitMinor: 1n,
        })
      ).kind,
    ).toBe("household_shape");
  });

  it("is for owners only, and revoking finds open ones only", async () => {
    expect(
      (
        await inviteNow(as("payer"), {
          email: "x@example.com",
          role: "payer",
          approvalLimitMinor: null,
        })
      ).kind,
    ).toBe("forbidden");
    expect((await listInvitations({ store: store() })(as("approver"))).kind).toBe("forbidden");
    await inviteNow(as("owner"), {
      email: "x@example.com",
      role: "payer",
      approvalLimitMinor: null,
    });
    const revoke = revokeInvitation({ store: store() });
    expect((await revoke(as("owner"), "inv_1")).kind).toBe("revoked");
    expect((await revoke(as("owner"), "inv_1")).kind).toBe("not_found");
    expect((await revoke(as("payer"), "inv_1")).kind).toBe("forbidden");
  });
});

describe("acceptInvitation", () => {
  const seen: string[] = [];
  const acceptor: InvitationAcceptor = {
    async accept(_token, _userId, email) {
      seen.push(email);
      return { kind: "accepted", workspaceId: WS, role: "payer" };
    },
  };
  const people = (email: string | null): PersonDirectory => ({
    memberships: async () => [],
    profile: async () => (email === null ? null : { email, name: null }),
  });

  it("uses the email on the sign-in account", async () => {
    const out = await acceptInvitation({ people: people("me@example.com"), acceptor })(
      "u",
      "other@example.com",
      "tok",
    );
    expect(out.kind).toBe("accepted");
    expect(seen.at(-1)).toBe("me@example.com");
  });

  it("answers invalid when the person has no email", async () => {
    expect(
      (await acceptInvitation({ people: people(null), acceptor })("u", null, "tok")).kind,
    ).toBe("invalid");
  });
});
