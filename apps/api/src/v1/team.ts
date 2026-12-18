/**
 * People and invitations (ADR 0018, 4.3). The role checks are in the use
 * cases; these routes only read the request and word the answer.
 */
import type { OpenInvitation, TeamMember } from "@ase/application";
import { v1, type ErrorCode } from "@ase/contracts";
import { Hono } from "hono";
import { memberAuth, personAuth, type MemberEnv, type PersonEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (ms: number) => new Date(ms).toISOString();
const naira = (minor: bigint | null) =>
  minor === null ? null : { minor: minor.toString(), currency: "NGN" as const };
const minorOf = (n: { minor: string } | null | undefined) => (n == null ? null : BigInt(n.minor));

const memberWire = (m: TeamMember) => ({
  userId: m.userId,
  name: m.name,
  email: m.email,
  role: m.role,
  approvalLimit: naira(m.approvalLimitMinor),
  joinedAt: iso(m.joinedAt),
});

const invitationWire = (i: OpenInvitation) => ({
  id: i.id,
  email: i.email,
  role: i.role,
  approvalLimit: naira(i.approvalLimitMinor),
  invitedBy: i.invitedBy,
  createdAt: iso(i.createdAt),
  expiresAt: iso(i.expiresAt),
});

const OWNER_ONLY: [ErrorCode, string] = ["forbidden", "Only an owner can do this."];
const NO_MEMBER: [ErrorCode, string] = ["not_found", "No such member in this workspace."];
const LAST_OWNER: [ErrorCode, string] = [
  "conflict",
  "A workspace keeps at least one owner. Make someone else an owner first.",
];
const HOUSEHOLD: [ErrorCode, string] = [
  "conflict",
  "A household has one owner and at most one approver.",
];

/** /v1/members and /v1/invitations: a member of the named workspace. */
export function teamRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  app.use("/members", memberAuth(deps));
  app.use("/members/*", memberAuth(deps));
  app.use("/invitations", memberAuth(deps));

  app.get("/members", async (c) => {
    const view = await deps.team.members(c.get("member"));
    return c.json<v1.MembersResponse>({ items: view.members.map(memberWire) });
  });

  app.patch("/members/:userId", async (c) => {
    const userId = c.req.param("userId");
    if (!UUID.test(userId)) return fail(c, 404, ...NO_MEMBER);
    const body = await readBody(c, v1.patchMemberRequest);
    if (!body.ok) return body.response;
    const out = await deps.team.change(c.get("member"), userId, {
      role: body.value.role,
      approvalLimitMinor: minorOf(body.value.approvalLimit),
    });
    switch (out.kind) {
      case "changed":
        return c.json(memberWire(out.member));
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_found":
        return fail(c, 404, ...NO_MEMBER);
      case "last_owner":
        return fail(c, 409, ...LAST_OWNER);
      case "household_shape":
        return fail(c, 409, ...HOUSEHOLD);
    }
  });

  app.delete("/members/:userId", async (c) => {
    const userId = c.req.param("userId");
    if (!UUID.test(userId)) return fail(c, 404, ...NO_MEMBER);
    const out = await deps.team.remove(c.get("member"), userId);
    switch (out.kind) {
      case "removed":
        return c.body(null, 204);
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_found":
        return fail(c, 404, ...NO_MEMBER);
      case "last_owner":
        return fail(c, 409, ...LAST_OWNER);
    }
  });

  app.get("/invitations", async (c) => {
    const out = await deps.team.invitations(c.get("member"));
    if (out.kind === "forbidden") return fail(c, 403, ...OWNER_ONLY);
    return c.json({ items: out.items.map(invitationWire) });
  });

  app.post("/invitations", async (c) => {
    const body = await readBody(c, v1.createInvitationRequest);
    if (!body.ok) return body.response;
    const out = await deps.team.invite(c.get("member"), {
      email: body.value.email,
      role: body.value.role,
      approvalLimitMinor: minorOf(body.value.approvalLimit),
    });
    switch (out.kind) {
      case "invited":
        // The token goes in the fragment, so it never reaches a server log
        // when the link is opened (ADR 0018, assumption 5: no email yet).
        return c.json(
          {
            invitation: invitationWire(out.invitation),
            link: `${deps.team.appUrl}/invite#${out.token}`,
          },
          201,
        );
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "already_member":
        return fail(c, 409, "conflict", "This person is already in the workspace.");
      case "household_shape":
        return fail(c, 409, ...HOUSEHOLD);
    }
  });

  // Checked on this route alone: /invitations/accept needs no membership.
  app.delete("/invitations/:id", memberAuth(deps), async (c) => {
    const out = await deps.team.revoke(c.get("member"), c.req.param("id"));
    switch (out.kind) {
      case "revoked":
        return c.body(null, 204);
      case "forbidden":
        return fail(c, 403, ...OWNER_ONLY);
      case "not_found":
        return fail(c, 404, "not_found", "No open invitation with this id.");
    }
  });

  return app;
}

/** POST /v1/invitations/accept: signed in, not yet a member. */
export function acceptRoutes(deps: ApiDeps): Hono<PersonEnv> {
  const app = new Hono<PersonEnv>();
  app.use("/invitations/accept", personAuth(deps));
  app.post("/invitations/accept", async (c) => {
    const body = await readBody(c, v1.acceptInvitationRequest);
    if (!body.ok) return body.response;
    const identity = c.get("identity");
    const out = await deps.team.accept(identity.userId, identity.email, body.value.token);
    if (out.kind === "invalid") {
      return fail(
        c,
        410,
        "invitation_invalid",
        "This invitation can't be used. Ask the owner for a new one.",
      );
    }
    return c.json({ workspaceId: out.workspaceId, role: out.role });
  });
  return app;
}
