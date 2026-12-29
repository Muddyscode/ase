"use server";

import { revalidatePath } from "next/cache";
import type { v1 } from "@ase/contracts";
import type { z } from "zod";
import { currentWorkspace, workspaceApi } from "../../_lib/member-api";
import { formatAmount } from "../../_lib/wire";
import { AUDIENCE_ORDER, cleanName } from "./words";

/**
 * Screen 31's server actions. The workspace comes from the signed-in person,
 * never the browser. Only owners can save; the API checks that again, and
 * keeps who the workspace is for once its first live payment has settled.
 */

let seq = 0;
const next = () => (seq += 1);

export type SettingState =
  | { readonly kind: "idle" }
  | { readonly kind: "saved"; readonly seq: number; readonly words: string }
  | {
      readonly kind: "failed";
      readonly seq: number;
      readonly message: string;
      readonly typed: string;
    };

const failed = (typed: string, message: string): SettingState => ({
  kind: "failed",
  seq: next(),
  message,
  typed,
});

async function patch(
  body: z.input<typeof v1.patchWorkspaceRequest>,
  typed: string,
): Promise<SettingState | null> {
  const current = await currentWorkspace();
  if (current === null) return failed(typed, "Sign in to a workspace first.");
  const r = await workspaceApi.patch(current.workspace.id, body);
  if (!r.ok) return failed(typed, r.message);
  // The name shows in the app bar and the homes, so every page under /app.
  revalidatePath("/app", "layout");
  return null;
}

export async function renameWorkspace(_prev: SettingState, form: FormData): Promise<SettingState> {
  const raw = form.get("name");
  const typed = typeof raw === "string" ? raw.slice(0, 200) : "";
  const name = cleanName(typed);
  if (name === null) return failed(typed, "Give the workspace a name of 1 to 80 characters.");
  return (
    (await patch({ name }, typed)) ?? { kind: "saved", seq: next(), words: `Renamed to ${name}.` }
  );
}

export async function chooseAudience(_prev: SettingState, form: FormData): Promise<SettingState> {
  const raw = form.get("audience");
  const typed = typeof raw === "string" ? raw : "";
  const audience = AUDIENCE_ORDER.find((a) => a === typed);
  if (audience === undefined) return failed(typed, "Choose who the workspace is for.");
  return (
    (await patch({ audience }, typed)) ?? {
      kind: "saved",
      seq: next(),
      words: "Saved. Home now shows what matters for this choice.",
    }
  );
}

export async function refillSandbox(): Promise<SettingState> {
  const current = await currentWorkspace();
  if (current === null) return failed("", "Sign in to a workspace first.");
  const r = await workspaceApi.refillSandbox(current.workspace.id);
  if (!r.ok) return failed("", r.message);
  revalidatePath("/app", "layout");
  const balance = formatAmount(r.value.balance);
  return {
    kind: "saved",
    seq: next(),
    words:
      r.value.added === null
        ? `Nothing to add. The balance is ${balance}.`
        : `Added ${formatAmount(r.value.added)}. The balance is ${balance}.`,
  };
}
