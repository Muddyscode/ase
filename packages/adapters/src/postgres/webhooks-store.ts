/**
 * Webhooks over Postgres (migration 0036). Addresses and deliveries are
 * read in one workspace as ase_app under RLS; the worker's side goes
 * through 0036's security-definer functions, which serve every workspace.
 * The sealed secret is never selected here: ase_app can't read that column
 * except through the claim function.
 */
import {
  WEBHOOK_EVENT_NAMES,
  type DueDelivery,
  type WebhookDeliveryRecord,
  type WebhookEndpointRecord,
  type WebhookEvent,
  type WebhookOffReason,
  type WebhookOutbox,
  type WebhooksStore,
  type WebhooksTransaction,
} from "@ase/application";
import { WorkspaceId } from "@ase/domain";
import { approvalsScope } from "./approvals-store";
import { at, ms, toInstant } from "./intent-store";
import type { Database, Sql } from "./sql";

const isEvent = (v: string): v is WebhookEvent =>
  (WEBHOOK_EVENT_NAMES as readonly string[]).includes(v);
const REASONS: readonly WebhookOffReason[] = ["by_person", "by_key", "failing"];
const isReason = (v: string): v is WebhookOffReason => (REASONS as readonly string[]).includes(v);

interface EndpointRow {
  id: string;
  url: string;
  events: string[];
  created_ms: string;
  disabled_ms: string | null;
  disabled_reason: string | null;
}

const ENDPOINT = `e.id, e.url, e.events, ${ms("e.created_at")} as created_ms,
  case when e.disabled_at is null then null else ${ms("e.disabled_at")} end as disabled_ms,
  e.disabled_reason`;

function endpointRecord(r: EndpointRow): WebhookEndpointRecord {
  const events = r.events.filter(isEvent);
  if (events.length !== r.events.length) {
    throw new Error(`webhook endpoint ${r.id} has an unknown event`);
  }
  const reason = r.disabled_reason;
  if (reason !== null && !isReason(reason)) {
    throw new Error(`webhook endpoint ${r.id} has an unknown off reason`);
  }
  return {
    id: r.id,
    url: r.url,
    events,
    createdAt: toInstant(r.created_ms),
    disabledAt: r.disabled_ms === null ? null : toInstant(r.disabled_ms),
    disabledReason: reason,
  };
}

interface DeliveryRow {
  id: string;
  event: string;
  intent_id: string;
  state: string;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  next_ms: string;
  created_ms: string;
  delivered_ms: string | null;
}

const STATES = ["pending", "delivered", "dead"] as const;

function deliveryRecord(r: DeliveryRow): WebhookDeliveryRecord {
  const state = STATES.find((s) => s === r.state);
  if (!isEvent(r.event) || state === undefined) {
    throw new Error(`webhook delivery ${r.id} has an unknown event or state`);
  }
  return {
    id: r.id,
    event: r.event,
    intentId: r.intent_id,
    state,
    attempts: r.attempts,
    lastStatus: r.last_status,
    lastError: r.last_error,
    nextAttemptAt: state === "pending" ? toInstant(r.next_ms) : null,
    createdAt: toInstant(r.created_ms),
    deliveredAt: r.delivered_ms === null ? null : toInstant(r.delivered_ms),
  };
}

function transaction(sql: Sql, workspaceId: string): WebhooksTransaction {
  const one = async (id: string) => {
    const rows = await sql.query<EndpointRow>(
      `select ${ENDPOINT} from public.webhook_endpoints e where e.workspace_id = $1 and e.id = $2`,
      [workspaceId, id],
    );
    return rows[0] === undefined ? null : endpointRecord(rows[0]);
  };
  return {
    async workspaceKind() {
      const rows = await sql.query<{ kind: string }>(
        "select kind from public.workspaces where id = $1",
        [workspaceId],
      );
      const kind = rows[0]?.kind;
      if (kind !== "sandbox" && kind !== "live") {
        throw new Error(`workspace ${workspaceId} has no known kind`);
      }
      return kind;
    },

    async endpoints() {
      const rows = await sql.query<EndpointRow>(
        `select ${ENDPOINT} from public.webhook_endpoints e where e.workspace_id = $1
         order by e.created_at desc, e.id desc limit 100`,
        [workspaceId],
      );
      return rows.map(endpointRecord);
    },

    endpoint: one,

    async create(by, url, events, sealedSecret) {
      // The 0036 trigger counts working addresses under a lock; a savepoint
      // keeps its refusal from spoiling the transaction.
      await sql.query("savepoint webhook_create");
      let id: string;
      try {
        const rows = await sql.query<{ id: string }>(
          `insert into public.webhook_endpoints
             (workspace_id, url, events, secret_sealed, created_by_user, created_by_key)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [
            workspaceId,
            url,
            events,
            sealedSecret,
            by.kind === "person" ? by.userId : null,
            by.kind === "key" ? by.keyId : null,
          ],
        );
        id = (rows[0] as { id: string }).id;
      } catch (error) {
        await sql.query("rollback to savepoint webhook_create");
        if (/at most 10 working webhook addresses/.test(String(error))) return null;
        throw error;
      }
      await sql.query("release savepoint webhook_create");
      const created = await one(id);
      if (created === null) throw new Error(`webhook endpoint ${id} was not stored`);
      return created;
    },

    async disable(id, reason) {
      const rows = await sql.query<{ id: string }>(
        `update public.webhook_endpoints set disabled_at = now(), disabled_reason = $3
         where workspace_id = $1 and id = $2 and disabled_at is null returning id`,
        [workspaceId, id, reason],
      );
      return rows.length > 0;
    },

    async deliveries(endpointId, before, limit) {
      const rows = await sql.query<DeliveryRow>(
        `select d.id, d.event, d.intent_id, d.state, d.attempts, d.last_status, d.last_error,
                ${ms("d.next_attempt_at")} as next_ms, ${ms("d.created_at")} as created_ms,
                case when d.delivered_at is null then null else ${ms("d.delivered_at")} end
                  as delivered_ms
         from public.webhook_deliveries d
         where d.workspace_id = $1 and d.endpoint_id = $2
           and ($3::text is null or (d.created_at, d.id) < (${at("$3")}, $4::uuid))
         order by d.created_at desc, d.id desc
         limit $5`,
        [
          workspaceId,
          endpointId,
          before === null ? null : String(before.createdAt),
          before?.id ?? null,
          limit,
        ],
      );
      return rows.map(deliveryRecord);
    },
  };
}

export function postgresWebhooksStore(db: Database): WebhooksStore {
  return {
    inWorkspace(workspaceId, fn) {
      return db.transaction(async (sql) => {
        await approvalsScope(sql, workspaceId);
        return fn(transaction(sql, workspaceId));
      });
    },
  };
}

interface DueRow {
  id: string;
  workspace_id: string;
  endpoint_id: string;
  url: string;
  secret_sealed: string;
  event: string;
  intent_id: string;
  intent_status: string;
  created_ms: string;
  attempts: number;
}

export function postgresWebhookOutbox(db: Sql): WebhookOutbox {
  return {
    async claim(limit, leaseMs, now) {
      const rows = await db.query<DueRow>(
        `select * from app.claim_webhook_deliveries($1, $2, ${at("$3")})`,
        [limit, leaseMs, String(now)],
      );
      return rows.map((r): DueDelivery => {
        if (!isEvent(r.event)) throw new Error(`webhook delivery ${r.id} has an unknown event`);
        return {
          id: r.id,
          workspaceId: WorkspaceId(r.workspace_id),
          endpointId: r.endpoint_id,
          url: r.url,
          sealedSecret: r.secret_sealed,
          event: r.event,
          intentId: r.intent_id,
          intentStatus: r.intent_status,
          createdAt: toInstant(r.created_ms),
          attempt: r.attempts,
        };
      });
    },
    async delivered(id, status, now) {
      await db.query(`select app.webhook_delivered($1, $2, ${at("$3")})`, [
        id,
        status,
        String(now),
      ]);
    },
    async failed(id, status, error, now) {
      await db.query(`select app.webhook_failed($1, $2, $3, ${at("$4")})`, [
        id,
        status,
        error,
        String(now),
      ]);
    },
  };
}
