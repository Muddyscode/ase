"use server";

import { currentWorkspace, workspaceApi } from "../../../_lib/member-api";
import { sealWords, type SealWords } from "./receipt";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Screen 24's "Verify seal". The workspace comes from the signed-in person,
 * never the browser; the API recomputes every hash, link and signature.
 */
export async function verifySeal(intentId: string): Promise<SealWords> {
  if (!UUID.test(intentId)) return { holds: false, text: "That is not a payment." };
  const here = await currentWorkspace();
  if (here === null) return { holds: false, text: "Sign in again to check this receipt." };
  const r = await workspaceApi.verifyReceipt(here.workspace.id, intentId);
  if (!r.ok) return { holds: false, text: r.message };
  return sealWords(r.value);
}
