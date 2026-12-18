/**
 * The per-minute key counter and the API request log (migration 0030).
 * Both call security-definer functions: ase_app cannot read either table.
 */
import type { KeyRequestCounter, RequestLog } from "@ase/application";
import { at } from "./intent-store";
import type { Database } from "./sql";

export function postgresKeyRequestCounter(db: Database): KeyRequestCounter {
  return {
    async count(keyId, now) {
      const rows = await db.query<{ n: number }>(
        `select app.count_key_request($1::uuid, ${at("$2")}) as n`,
        [keyId, String(now)],
      );
      const n = rows[0]?.n;
      if (typeof n !== "number") throw new Error("count_key_request returned no count");
      return n;
    },
  };
}

export function postgresRequestLog(db: Database): RequestLog {
  return {
    async write(e) {
      await db.query(
        `select app.log_api_request($1::uuid, $2, $3, $4, $5::integer, $6, $7::integer)`,
        [e.workspaceId, e.caller, e.method, e.path, e.status, e.errorCode, e.durationMs],
      );
    },
  };
}
