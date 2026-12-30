/**
 * Developers over Postgres (ADR 0018, 4.9; migrations 0027 and 0033). The
 * API connects as ase_app, which RLS keeps to one workspace. Asking, making,
 * rotating and revoking keys go only through the 0027 functions, which
 * check the person's role again; a refusal there answers "refused".
 * Only a key's prefix and hash ever reach the database.
 */
import {
  KEY_ENVIRONMENTS,
  KEY_REQUEST_SOURCES,
  KEY_REQUEST_STATES,
  KEY_SCOPES,
  type DevelopersStore,
  type DevelopersTransaction,
  type KeyEnvironment,
  type KeyRecord,
  type KeyRequestRecord,
  type KeyRequestSource,
  type KeyRequestState,
  type KeyScope,
  type KeyWrite,
  type PublicKeyRequests,
} from "@ase/application";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const errorCode = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

/** Every refusal the 0027 key functions raise: role, request, agent, prefix. */
const REFUSED = new Set(["42501", "P0001", "P0002", "23505", "22023"]);

const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: string): v is T =>
    (values as readonly string[]).includes(v);
const isEnvironment = oneOf<KeyEnvironment>(KEY_ENVIRONMENTS);
const isScope = oneOf<KeyScope>(KEY_SCOPES);
const isSource = oneOf<KeyRequestSource>(KEY_REQUEST_SOURCES);
const isState = oneOf<KeyRequestState>(KEY_REQUEST_STATES);

const scopes = (owner: string, values: readonly string[]): KeyScope[] =>
  values.map((s) => {
    if (!isScope(s)) throw new Error(`${owner} has an unknown scope ${s}`);
    return s;
  });

interface KeyRow {
  id: string;
  agent_id: string;
  agent_name: string;
  key_prefix: string;
  environment: string;
  scopes: string[];
  limit_per_payment_minor: string | null;
  limit_per_day_minor: string | null;
  limit_requests_per_minute: number | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

const keyRecord = (r: KeyRow): KeyRecord => {
  if (!isEnvironment(r.environment)) throw new Error(`key ${r.id} has an unknown environment`);
  return {
    id: r.id,
    prefix: r.key_prefix,
    agentId: r.agent_id,
    agentName: r.agent_name,
    environment: r.environment,
    scopes: scopes(`key ${r.id}`, r.scopes),
    limits: {
      perPaymentMinor:
        r.limit_per_payment_minor === null ? null : BigInt(r.limit_per_payment_minor),
      perDayMinor: r.limit_per_day_minor === null ? null : BigInt(r.limit_per_day_minor),
      requestsPerMinute: r.limit_requests_per_minute,
    },
    createdAt: toInstant(r.created_at),
    lastUsedAt: r.last_used_at === null ? null : toInstant(r.last_used_at),
    revokedAt: r.revoked_at === null ? null : toInstant(r.revoked_at),
  };
};

interface RequestRow {
  id: string;
  source: string;
  environment: string;
  scopes: string[];
  use_case: string;
  status: string;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  key_id: string | null;
}

const requestRecord = (r: RequestRow): KeyRequestRecord => {
  if (!isSource(r.source) || !isEnvironment(r.environment) || !isState(r.status)) {
    throw new Error(`key request ${r.id} has an unknown source, environment or status`);
  }
  return {
    id: r.id,
    source: r.source,
    environment: r.environment,
    scopes: scopes(`key request ${r.id}`, r.scopes),
    purpose: r.use_case,
    status: r.status,
    createdAt: toInstant(r.created_at),
    decidedAt: r.decided_at === null ? null : toInstant(r.decided_at),
    decisionNote: r.decision_note,
    keyId: r.key_id,
  };
};

// Requests page at millisecond precision, like the cursor that pages them.
const CREATED = "date_trunc('milliseconds', r.created_at)";
const REQUEST_COLUMNS = `r.id, r.source, r.environment, r.scopes, r.use_case, r.status,
  ${ms("r.created_at")} as created_at,
  case when r.decided_at is null then null else ${ms("r.decided_at")} end as decided_at,
  r.decision_note, r.key_id`;

const KEY_COLUMNS = `id, agent_id, agent_name, key_prefix, environment, scopes,
  limit_per_payment_minor::text, limit_per_day_minor::text, limit_requests_per_minute,
  ${ms("created_at")} as created_at,
  case when revoked_at is null then null else ${ms("revoked_at")} end as revoked_at,
  case when last_used_at is null then null else ${ms("last_used_at")} end as last_used_at`;

/** Runs one 0027 call under a savepoint, so a refusal leaves the transaction usable. */
async function guarded(sql: Sql, name: string, run: () => Promise<string>): Promise<KeyWrite> {
  await sql.query(`savepoint ${name}`);
  try {
    const keyId = await run();
    await sql.query(`release savepoint ${name}`);
    return { kind: "made", keyId };
  } catch (error) {
    if (!REFUSED.has(errorCode(error) ?? "")) throw error;
    await sql.query(`rollback to savepoint ${name}`);
    return { kind: "refused" };
  }
}

function transaction(sql: Sql, workspaceId: string): DevelopersTransaction {
  return {
    async workspaceKind() {
      const rows = await sql.query<{ kind: string }>(
        "select kind from public.workspaces where id = $1",
        [workspaceId],
      );
      const kind = rows[0]?.kind;
      if (kind === undefined || !isEnvironment(kind)) {
        throw new Error(`workspace ${workspaceId} has no known kind`);
      }
      return kind;
    },

    async keys() {
      const rows = await sql.query<KeyRow>(`select ${KEY_COLUMNS} from app.workspace_keys()`);
      return rows.map(keyRecord);
    },

    async agents() {
      const rows = await sql.query<{
        id: string;
        name: string;
        status: "active" | "paused";
        created_at: string;
      }>(
        `select id, name, status, ${ms("created_at")} as created_at from public.agents
         where workspace_id = $1 and not is_desk and not is_supplier_agent
         order by created_at, id`,
        [workspaceId],
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        createdAt: toInstant(r.created_at),
      }));
    },

    async requests(before, limit, sandboxOnly) {
      const rows = await sql.query<RequestRow>(
        `select ${REQUEST_COLUMNS} from public.key_requests r
         where r.workspace_id = $1
           and (not $2::boolean or r.environment = 'sandbox')
           and ($3::bigint is null or (${CREATED}, r.id) < (${at("$3")}, $4::uuid))
         order by ${CREATED} desc, r.id desc
         limit $5`,
        [
          workspaceId,
          sandboxOnly,
          before === null ? null : String(before.createdAt),
          before === null ? null : before.id,
          limit,
        ],
      );
      return rows.map(requestRecord);
    },

    async request(id) {
      const rows = await sql.query<RequestRow>(
        `select ${REQUEST_COLUMNS} from public.key_requests r
         where r.workspace_id = $1 and r.id = $2::uuid`,
        [workspaceId, id],
      );
      return rows[0] === undefined ? null : requestRecord(rows[0]);
    },

    async profile(userId) {
      const rows = await sql.query<{ email: string | null; name: string | null }>(
        "select email, name from app.person_profile($1::uuid)",
        [userId],
      );
      const row = rows[0];
      return row === undefined || row.email === null ? null : { email: row.email, name: row.name };
    },

    async agent(agentId) {
      // Neither the desk nor the supplier agent ever has a key.
      const rows = await sql.query<{ is_desk: boolean }>(
        "select is_desk or is_supplier_agent as is_desk from public.agents where workspace_id = $1 and id = $2::uuid",
        [workspaceId, agentId],
      );
      return rows[0] === undefined ? null : { isDesk: rows[0].is_desk };
    },

    async ask(userId, request) {
      const rows = await sql.query<{ id: string }>(
        `select app.request_key('app', $1::uuid, $2::uuid, $3, $4, null, $5, $6, $7::text[]) as id`,
        [
          workspaceId,
          userId,
          request.email,
          request.name,
          request.purpose,
          request.environment,
          [...request.scopes],
        ],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error("request_key returned nothing");
      return id;
    },

    createKey(userId, requestId, agentId, minted, limits) {
      return guarded(sql, "create_key", async () => {
        const rows = await sql.query<{ id: string }>(
          `select app.create_key($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::bigint, $7::bigint,
             $8::integer) as id`,
          [
            userId,
            requestId,
            agentId,
            minted.hash,
            minted.prefix,
            limits.perPaymentMinor === null ? null : limits.perPaymentMinor.toString(),
            limits.perDayMinor === null ? null : limits.perDayMinor.toString(),
            limits.requestsPerMinute,
          ],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error("create_key returned nothing");
        return id;
      });
    },

    rotate(userId, keyId, minted) {
      return guarded(sql, "rotate_key", async () => {
        const rows = await sql.query<{ id: string }>(
          "select app.rotate_key($1::uuid, $2::uuid, $3, $4) as id",
          [userId, keyId, minted.hash, minted.prefix],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error("rotate_key returned nothing");
        return id;
      });
    },

    async revoke(userId, keyId) {
      await sql.query("select app.revoke_key($1::uuid, $2::uuid)", [userId, keyId]);
    },
  };
}

export function postgresDevelopersStore(db: Database): DevelopersStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

/**
 * The public Developers page form. No workspace and no signed-in person:
 * 0027 stores it for you to decide in the console.
 */
export function postgresPublicKeyRequests(
  db: Database,
  scopesAsked: readonly KeyScope[],
): PublicKeyRequests {
  return {
    async count(addressHash) {
      const rows = await db.query<{ count: number }>(
        "select app.count_public_request($1) as count",
        [addressHash],
      );
      const count = rows[0]?.count;
      if (count === undefined) throw new Error("count_public_request returned nothing");
      return count;
    },

    async ask(request) {
      await db.query("select app.request_key_public($1, $2, $3, $4, $5, $6, $7, $8::text[])", [
        request.email,
        request.name,
        request.company,
        request.purpose,
        request.framework,
        request.monthlyPayments,
        request.callbackUrl,
        [...scopesAsked],
      ]);
    },
  };
}
