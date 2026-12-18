/**
 * The team over Postgres (ADR 0018, 4.3; migration 0021). Every transaction
 * sets app.workspace_id, so RLS shows one workspace, and app.actor_user_id,
 * so the activity log records who changed the team.
 */
import type {
  AcceptOutcome,
  InvitationAcceptor,
  InvitationTokens,
  MemberRole,
  OpenInvitation,
  TeamStore,
  TeamTransaction,
} from "@ase/application";
import { WorkspaceId } from "@ase/domain";
import { createHash, randomBytes } from "node:crypto";
import { LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const errorCode = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

const limit = (text: string | null) => (text === null ? null : BigInt(text));

interface InvitationRow {
  id: string;
  email: string;
  role: MemberRole;
  approval_limit_minor: string | null;
  invited_by: string;
  created_at: string;
  expires_at: string;
}

const INVITATION_COLUMNS = `id, email, role, approval_limit_minor::text, invited_by,
  ${ms("created_at")} as created_at, ${ms("expires_at")} as expires_at`;

const invitation = (r: InvitationRow): OpenInvitation => ({
  id: r.id,
  email: r.email,
  role: r.role,
  approvalLimitMinor: limit(r.approval_limit_minor),
  invitedBy: r.invited_by,
  createdAt: toInstant(r.created_at),
  expiresAt: toInstant(r.expires_at),
});

function transaction(sql: Sql, workspaceId: string): TeamTransaction {
  return {
    async audience() {
      const rows = await sql.query<{ audience: "household" | "founder" | "business" | null }>(
        "select audience from public.workspaces where id = $1",
        [workspaceId],
      );
      return rows[0]?.audience ?? null;
    },

    async members() {
      const rows = await sql.query<{
        user_id: string;
        name: string | null;
        email: string | null;
        role: MemberRole;
        approval_limit_minor: string | null;
        joined_at: string;
      }>(
        `with people as (select * from app.workspace_people())
         select m.user_id::text, p.name, p.email, m.role, m.approval_limit_minor::text,
                ${ms("m.created_at")} as joined_at
         from public.members m left join people p on p.user_id = m.user_id
         where m.workspace_id = $1
         order by m.created_at,
                  array_position(array['owner', 'approver', 'payer', 'finance_viewer',
                                       'developer'], m.role),
                  m.user_id`,
        [workspaceId],
      );
      return rows.map((r) => ({
        userId: r.user_id,
        name: r.name,
        email: r.email,
        role: r.role,
        approvalLimitMinor: limit(r.approval_limit_minor),
        joinedAt: toInstant(r.joined_at),
      }));
    },

    async changeMember(userId, role, approvalLimitMinor) {
      await sql.query(
        `update public.members set role = $3, approval_limit_minor = $4::bigint
         where workspace_id = $1 and user_id = $2::uuid`,
        [
          workspaceId,
          userId,
          role,
          approvalLimitMinor === null ? null : approvalLimitMinor.toString(),
        ],
      );
    },

    async removeMember(userId) {
      await sql.query("delete from public.members where workspace_id = $1 and user_id = $2::uuid", [
        workspaceId,
        userId,
      ]);
    },

    async openInvitations() {
      const rows = await sql.query<InvitationRow>(
        `select ${INVITATION_COLUMNS} from public.invitations
         where workspace_id = $1 and accepted_at is null and revoked_at is null
           and expires_at > now()
         order by created_at, id`,
        [workspaceId],
      );
      return rows.map(invitation);
    },

    async revokeOpenFor(email) {
      // An expired one is still "open" to the unique index, so it goes too.
      await sql.query(
        `update public.invitations set revoked_at = now()
         where workspace_id = $1 and email = $2 and accepted_at is null and revoked_at is null`,
        [workspaceId, email],
      );
    },

    async invite(n) {
      const rows = await sql.query<InvitationRow>(
        `insert into public.invitations
           (workspace_id, email, role, approval_limit_minor, token_hash, invited_by)
         values ($1, $2, $3, $4::bigint, $5, $6::uuid)
         returning ${INVITATION_COLUMNS}`,
        [
          workspaceId,
          n.email,
          n.role,
          n.approvalLimitMinor === null ? null : n.approvalLimitMinor.toString(),
          n.tokenHash,
          n.invitedBy,
        ],
      );
      const r = rows[0];
      if (r === undefined) throw new Error("invitation insert returned nothing");
      return invitation(r);
    },

    async revokeInvitation(id) {
      if (!UUID.test(id)) return false;
      const rows = await sql.query<{ id: string }>(
        `update public.invitations set revoked_at = now()
         where workspace_id = $1 and id = $2::uuid and accepted_at is null and revoked_at is null
           and expires_at > now()
         returning id`,
        [workspaceId, id],
      );
      return rows.length === 1;
    },
  };
}

export function postgresTeamStore(db: Database): TeamStore {
  return {
    inWorkspace(workspaceId, actorUserId, fn) {
      return db.transaction(async (sql) => {
        await sql.query(
          `select set_config('app.workspace_id', $1, true),
                  set_config('app.actor_user_id', $2, true),
                  set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                  set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
          [workspaceId, UUID.test(actorUserId) ? actorUserId : ""],
        );
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

/** 32 random bytes, base64url: 43 characters. The hash matches migration 0021's. */
export const randomInvitationTokens: InvitationTokens = {
  issue() {
    const token = randomBytes(32).toString("base64url");
    return { token, hash: createHash("sha256").update(token, "utf8").digest("hex") };
  },
};

/** Every refusal from app.accept_invitation, and the household check at commit. */
const INVALID_CODES = new Set(["P0002", "23505", "22023", "42501", "23514"]);

export function postgresInvitationAcceptor(db: Database): InvitationAcceptor {
  return {
    async accept(token, userId, email): Promise<AcceptOutcome> {
      if (!UUID.test(userId)) return { kind: "invalid" };
      try {
        return await db.transaction(async (sql) => {
          await sql.query(
            `select set_config('app.actor_user_id', $1, true),
                    set_config('lock_timeout', '${LOCK_TIMEOUT_MS}', true),
                    set_config('statement_timeout', '${STATEMENT_TIMEOUT_MS}', true)`,
            [userId],
          );
          const rows = await sql.query<{ workspace_id: string; role: MemberRole }>(
            "select workspace_id, role from app.accept_invitation($1, $2::uuid, $3)",
            [token, userId, email],
          );
          const r = rows[0];
          if (r === undefined) throw new Error("accept_invitation returned nothing");
          return { kind: "accepted", workspaceId: WorkspaceId(r.workspace_id), role: r.role };
        });
      } catch (error) {
        if (INVALID_CODES.has(errorCode(error) ?? "")) return { kind: "invalid" };
        throw error;
      }
    },
  };
}
