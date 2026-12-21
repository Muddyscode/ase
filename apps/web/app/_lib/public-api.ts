import { errorResponse, v1 } from "@ase/contracts";
import { connection } from "next/server";
import { readConfig } from "./settings";

/**
 * The website asking the Àṣẹ API on a visitor's behalf, with no sign-in
 * (screen 52). Only the public key request lives here.
 *
 * The API limits public requests per address. This server calls from
 * Vercel's addresses, so it names the visitor in x-ase-visitor. The API
 * believes that only with SITE_FORWARD_KEY, a secret both projects hold;
 * without it every visitor shares the website's one limit (unit 51).
 */

export type PublicAskResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /** The field the API refused, when it names one. */
      readonly field: string | null;
    };

const TIMEOUT_MS = 8_000;

export async function askForKeyPublic(
  body: v1.PublicKeyRequestBody,
  visitor: string | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<PublicAskResult> {
  await connection();
  const config = readConfig(env);
  if (config === null) {
    return {
      ok: false,
      code: "not_configured",
      message: "This page is not set up yet.",
      field: null,
    };
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  const siteKey = (env["SITE_FORWARD_KEY"] ?? "").trim();
  if (siteKey !== "" && visitor !== null) {
    headers["x-ase-site-key"] = siteKey;
    headers["x-ase-visitor"] = visitor;
  }

  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/v1/public/key-requests`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      code: "unreachable",
      message: "Àṣẹ did not answer. Try again.",
      field: null,
    };
  }
  if (res.status === 202) return { ok: true };

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Not JSON: a plain refusal below.
  }
  const err = errorResponse.safeParse(json);
  if (!err.success) {
    return {
      ok: false,
      code: "internal",
      message: "Something went wrong. Try again.",
      field: null,
    };
  }
  return {
    ok: false,
    code: err.data.error.code,
    message: err.data.error.message,
    field: fieldOf(err.data.error.details),
  };
}

/** The first field a validation answer names: details is [{ path: "a.b", message }]. */
export function fieldOf(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  const first: unknown = details[0];
  if (typeof first !== "object" || first === null || !("path" in first)) return null;
  const path = first.path;
  if (typeof path !== "string" || path === "") return null;
  return path.split(".")[0] ?? null;
}
