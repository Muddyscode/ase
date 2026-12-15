"use server";

import { memberApi } from "../../_lib/member-api";

export type KeyResult =
  | { readonly ok: true; readonly key: string; readonly prefix: string }
  | { readonly ok: false; readonly message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Makes a new agent key (ADR 0015, 5.2; B9, B10). The key passes through
 * here once, on its way to the person's screen, and is never stored or
 * logged. The agent's old key stops working at once.
 */
export async function makeKey(agentId: string): Promise<KeyResult> {
  if (!UUID.test(agentId)) return { ok: false, message: "This agent is not valid." };
  const r = await memberApi.newKey(agentId);
  if (r.ok) return { ok: true, key: r.value.key, prefix: r.value.keyPrefix };
  return { ok: false, message: r.message };
}
