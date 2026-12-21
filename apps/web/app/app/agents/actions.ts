"use server";

import { revalidatePath } from "next/cache";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";

/**
 * Screen 27's one action. The workspace comes from the signed-in person,
 * never the browser; the API checks the owner role and the agent again.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DisconnectResult =
  { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string };

export async function disconnectAgent(agentId: string): Promise<DisconnectResult> {
  if (!UUID.test(agentId)) return { ok: false, message: "That agent is not in this workspace." };
  const current = await currentWorkspace();
  if (current === null) return { ok: false, message: "Sign in to a workspace first." };
  const r = await workspaceApi.disconnectAgent(current.workspace.id, agentId);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/agents");
  revalidatePath("/app/developers", "layout");
  return { ok: true, name: r.value.name };
}
