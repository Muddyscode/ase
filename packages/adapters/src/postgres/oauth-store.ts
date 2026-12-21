/** OAuthStore over migration 0047's functions. Every secret arrives hashed. */
import { OAUTH_SCOPES, type OAuthScope, type RegisteredClient } from "@ase/domain";
import type { OAuthApproveOutcome, OAuthStore } from "@ase/application";
import type { Database } from "./sql";

const isScope = (s: string): s is OAuthScope => (OAUTH_SCOPES as readonly string[]).includes(s);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** postgres.js and PGlite both put the SQLSTATE on `code`. */
const sqlState = (e: unknown): string => {
  const code = (e as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
};

export function postgresOAuthStore(db: Database): OAuthStore {
  return {
    async registerClient(clientId, name, redirectUris, fromHash) {
      const rows = await db.query<{ ok: boolean }>(
        "select app.oauth_register_client($1, $2, $3::text[], $4) as ok",
        [clientId, name, [...redirectUris], fromHash],
      );
      return rows[0]?.ok === true;
    },

    async client(clientId) {
      const rows = await db.query<{ id: string; name: string; redirect_uris: string[] }>(
        "select * from app.oauth_client($1)",
        [clientId],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : ({ id: r.id, name: r.name, redirectUris: r.redirect_uris } satisfies RegisteredClient);
    },

    async start(i) {
      const rows = await db.query<{ id: string }>(
        "select app.oauth_start($1, $2, $3, $4::text[], $5, $6) as id",
        [i.client, i.redirectUri, i.codeChallenge, [...i.scopes], i.state, i.resource],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error("oauth_start returned nothing");
      return id;
    },

    async request(requestId) {
      if (!UUID.test(requestId)) return null;
      const rows = await db.query<{
        id: string;
        client_name: string;
        redirect_uri: string;
        scopes: string[];
        expires_ms: string | number;
      }>(
        `select id, client_name, redirect_uri, scopes,
           (extract(epoch from expires_at) * 1000)::bigint as expires_ms
         from app.oauth_request($1)`,
        [requestId],
      );
      const r = rows[0];
      return r === undefined
        ? null
        : {
            id: r.id,
            clientName: r.client_name,
            redirectUri: r.redirect_uri,
            scopes: r.scopes.filter(isScope),
            expiresAtMs: Number(r.expires_ms),
          };
    },

    async workspaces(userId) {
      if (!UUID.test(userId)) return [];
      const rows = await db.query<{
        id: string;
        name: string;
        kind: "sandbox" | "live";
        usable: boolean;
      }>("select * from app.oauth_workspaces($1)", [userId]);
      return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, usable: r.usable }));
    },

    async approve(i): Promise<OAuthApproveOutcome> {
      try {
        const rows = await db.query<{ redirect_uri: string; state: string | null }>(
          "select * from app.oauth_approve($1, $2, $3, $4, $5, $6, $7, $8)",
          [
            i.userId,
            i.requestId,
            i.workspaceId,
            i.budgetMinor.toString(),
            i.capMinor.toString(),
            i.codeHash,
            i.keyPrefix,
            i.keyHash,
          ],
        );
        const r = rows[0];
        if (r === undefined) return { kind: "not_found" };
        return { kind: "approved", redirectUri: r.redirect_uri, state: r.state };
      } catch (e) {
        const message = e instanceof Error ? e.message : "";
        switch (sqlState(e)) {
          case "P0002":
            return { kind: "not_found" };
          case "42501":
            return { kind: "not_owner" };
          case "22023":
            return { kind: "invalid" };
          case "P0001":
            return /sandbox/.test(message) ? { kind: "not_sandbox" } : { kind: "answered" };
          default:
            throw e;
        }
      }
    },

    async deny(userId, requestId) {
      try {
        const rows = await db.query<{ redirect_uri: string; state: string | null }>(
          "select * from app.oauth_deny($1, $2)",
          [userId, requestId],
        );
        const r = rows[0];
        return r === undefined ? null : { redirectUri: r.redirect_uri, state: r.state };
      } catch (e) {
        if (sqlState(e) === "P0002") return null;
        throw e;
      }
    },

    async code(codeHash) {
      const rows = await db.query<{
        client_id: string;
        redirect_uri: string;
        code_challenge: string;
        resource: string;
      }>("select * from app.oauth_code($1)", [codeHash]);
      const r = rows[0];
      return r === undefined
        ? null
        : {
            client: r.client_id,
            redirectUri: r.redirect_uri,
            codeChallenge: r.code_challenge,
            resource: r.resource,
          };
    },

    async redeem(codeHash, accessHash, refreshHash) {
      const rows = await db.query<{ key_id: string; scopes: string[] }>(
        "select * from app.oauth_redeem_code($1, $2, $3)",
        [codeHash, accessHash, refreshHash],
      );
      const r = rows[0];
      return r === undefined ? null : { keyId: r.key_id, scopes: r.scopes.filter(isScope) };
    },

    async refresh(oldHash, client, accessHash, refreshHash) {
      if (!UUID.test(client)) return null;
      const rows = await db.query<{ key_id: string; scopes: string[] }>(
        "select * from app.oauth_refresh($1, $2, $3, $4)",
        [oldHash, client, accessHash, refreshHash],
      );
      const r = rows[0];
      return r === undefined ? null : { keyId: r.key_id, scopes: r.scopes.filter(isScope) };
    },
  };
}
