"use server";

import { v1 } from "@ase/contracts";
import { revalidatePath } from "next/cache";
import { formatAmount } from "../../_lib/wire";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import type { Pause, SearchItem } from "./format";

/**
 * The shell's server actions. Each one finds the workspace from the signed-in
 * person, never from the browser, and the API applies every rule again:
 * pausing is for owners (rule 20) whatever this file says.
 */

export type ShellResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

const NO_WORKSPACE = { ok: false, message: "Sign in to a workspace first." } as const;

export async function pauseAgent(until: string): Promise<ShellResult<Pause>> {
  const parsed = v1.pauseRequest.safeParse({ for: until });
  if (!parsed.success) return { ok: false, message: "Choose how long to pause for." };
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.pause(current.workspace.id, parsed.data.for);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app", "layout");
  return { ok: true, value: r.value };
}

export async function resumeAgent(): Promise<ShellResult<Pause>> {
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.resume(current.workspace.id);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app", "layout");
  return { ok: true, value: r.value };
}

/**
 * What search looks through besides pages: the 50 newest payments this
 * person may read. There is no search endpoint yet (assumption 2 in
 * docs/build-log/unit-39.md), so the browser filters this list.
 */
export async function searchPayments(): Promise<ShellResult<SearchItem[]>> {
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  // Developers can't read payments (ADR 0016); asking would only be refused.
  if (current.role === "developer") return { ok: true, value: [] };
  const r = await workspaceApi.payments(current.workspace.id, { limit: 50 });
  if (!r.ok) return { ok: false, message: r.message };
  return {
    ok: true,
    value: r.value.items.map((p) => ({
      id: p.intentId,
      group: "Payments",
      title: p.merchant ?? p.task,
      detail: formatAmount(p.amount),
      words: `${p.task} ${p.reason} ${p.agentName} ${p.status.replaceAll("_", " ")}`,
      href: `/app/intents/${p.intentId}`,
      action: null,
    })),
  };
}

export async function markAllRead(): Promise<void> {
  const current = await currentWorkspace();
  if (current === null) return;
  await workspaceApi.markRead(current.workspace.id, { all: true });
  revalidatePath("/app", "layout");
}

export async function savePreferences(
  prefs: v1.NotificationPreferences,
): Promise<ShellResult<v1.NotificationPreferences>> {
  const parsed = v1.notificationPreferences.safeParse(prefs);
  if (!parsed.success) return { ok: false, message: "These choices are not valid." };
  const current = await currentWorkspace();
  if (current === null) return NO_WORKSPACE;
  const r = await workspaceApi.setPreferences(current.workspace.id, parsed.data);
  return r.ok ? { ok: true, value: r.value } : { ok: false, message: r.message };
}
