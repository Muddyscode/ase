"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { microFromUsd } from "../../_lib/admin-format";
import { adminApi } from "../../_lib/member-api";
import { siteOrigin } from "../../_lib/settings";

export type AdminActionResult =
  { readonly ok: true; readonly note?: string } | { readonly ok: false; readonly message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAD: AdminActionResult = { ok: false, message: "This item is not valid." };

function done<T>(r: { ok: true; value: T } | { ok: false; message: string }): AdminActionResult {
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/admin");
  return { ok: true };
}

async function signInAddress(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${siteOrigin(`${proto}://${host}`) ?? `${proto}://${host}`}/sign-in`;
}

/**
 * Approves a request (ADR 0015, rule 8) and hands back the note for the
 * admin to send themselves (Q2 a): nothing is emailed automatically.
 */
export async function approveRequest(
  id: string,
  name: string,
  email: string | null,
): Promise<AdminActionResult> {
  if (!UUID.test(id)) return BAD;
  const r = await adminApi.approve(id);
  if (!r.ok) return { ok: false, message: r.message };
  revalidatePath("/app/admin");
  const first = name.trim().split(/\s+/)[0] ?? "";
  const note = [
    `Hi ${first},`,
    "",
    "Your Àṣẹ sandbox is ready. It uses fake money only.",
    "",
    `1. Sign in at ${await signInAddress()}${email === null ? "" : ` with ${email}`}.`,
    "2. Open Developers and make your agent key. It is shown once, so copy it then.",
    "3. Follow the docs to connect your agent, and ask it to spend.",
    "",
    "Your sandbox allows 50 requests a day to start. Reply here if you need more.",
  ].join("\n");
  return { ok: true, note };
}

export async function rejectRequest(id: string, note: string): Promise<AdminActionResult> {
  if (!UUID.test(id)) return BAD;
  const text = note.trim();
  if (text.length > 2000) return { ok: false, message: "A note is at most 2,000 characters." };
  return done(await adminApi.reject(id, text === "" ? null : text));
}

export async function changeSandbox(
  id: string,
  action: "pause" | "resume" | "remove",
): Promise<AdminActionResult> {
  if (!UUID.test(id) || !["pause", "resume", "remove"].includes(action)) return BAD;
  return done(await adminApi.sandbox(id, action));
}

export async function setDailyLimit(id: string, text: string): Promise<AdminActionResult> {
  if (!UUID.test(id)) return BAD;
  const limit = Number(text.trim());
  if (!/^\d{1,3}$/.test(text.trim()) || limit < 1 || limit > 500) {
    return { ok: false, message: "A daily limit is a whole number from 1 to 500." };
  }
  return done(await adminApi.limit(id, limit));
}

export async function setClaudeLimit(text: string): Promise<AdminActionResult> {
  const micro = microFromUsd(text);
  if (micro === null || micro > 10_000_000_000) {
    return { ok: false, message: "Enter dollars from 0 to 10,000, like 10 or 12.50." };
  }
  return done(await adminApi.settings({ limitMicroUsd: micro }));
}

export async function setChecks(enabled: boolean): Promise<AdminActionResult> {
  if (typeof enabled !== "boolean") return BAD;
  return done(await adminApi.settings({ checksEnabled: enabled }));
}
