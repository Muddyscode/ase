import {
  errorResponse,
  inboxResponse,
  intentDetailResponse,
  meResponse,
  memberDecisionResponse,
  receiptResponse,
  verifyResponse,
  type InboxResponse,
  type IntentDetailResponse,
  type MeResponse,
  type MemberDecisionResponse,
  type ReceiptResponse,
  type VerifyResponse,
} from "@ase/contracts";
import { connection } from "next/server";
import type { z } from "zod";
import { readConfig, type DashboardConfig } from "./settings";
import { supabaseServer } from "./supabase-server";

/**
 * The dashboard's only way to the Àṣẹ API, on the server. It forwards the
 * person's Supabase access token; the API checks the signature, finds their
 * workspace and applies every rule. This file decides nothing about money.
 */

export type ApiResult<T> =
  | { readonly ok: true; readonly value: T; readonly replayed: boolean }
  | {
      readonly ok: false;
      /** 0 when the API could not be reached at all. */
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly details: unknown;
    };

const TIMEOUT_MS = 8_000;

async function accessToken(config: DashboardConfig): Promise<string | null> {
  const supabase = await supabaseServer(config);
  // getSession reads the cookie without asking Supabase. That is safe here
  // because nothing in this app trusts it: the API verifies the token's
  // signature on every call, and refuses anything it cannot verify.
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

async function call<S extends z.ZodType>(
  schema: S,
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string } = {},
): Promise<ApiResult<z.infer<S>>> {
  // Per person, per request: never prerendered or cached at build time.
  await connection();
  const config = readConfig();
  if (config === null) {
    return {
      ok: false,
      status: 0,
      code: "not_configured",
      message: "The dashboard is not configured.",
      details: null,
    };
  }
  const token = await accessToken(config);
  if (token === null) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Sign in again.",
      details: null,
    };
  }
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.idempotencyKey !== undefined) headers["idempotency-key"] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/v1/member${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "unreachable",
      message: "Àṣẹ did not answer. Try again.",
      details: null,
    };
  }

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Not JSON: handled below as an unexpected answer.
  }
  if (res.ok) {
    const parsed = schema.safeParse(json);
    if (parsed.success) {
      return {
        ok: true,
        value: parsed.data,
        replayed: res.headers.get("idempotent-replayed") === "true",
      };
    }
    return {
      ok: false,
      status: res.status,
      code: "bad_answer",
      message: "Àṣẹ sent an answer this page does not understand.",
      details: null,
    };
  }
  const err = errorResponse.safeParse(json);
  return err.success
    ? {
        ok: false,
        status: res.status,
        code: err.data.error.code,
        message: err.data.error.message,
        details: err.data.error.details,
      }
    : {
        ok: false,
        status: res.status,
        code: "internal",
        message: "Something went wrong. Try again.",
        details: null,
      };
}

export const memberApi = {
  me: (): Promise<ApiResult<MeResponse>> => call(meResponse, "/me"),
  inbox: (after?: string): Promise<ApiResult<InboxResponse>> =>
    call(
      inboxResponse,
      `/inbox?limit=50${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`,
    ),
  intent: (id: string): Promise<ApiResult<IntentDetailResponse>> =>
    call(intentDetailResponse, `/intents/${encodeURIComponent(id)}`),
  receipt: (id: string): Promise<ApiResult<ReceiptResponse>> =>
    call(receiptResponse, `/receipts/${encodeURIComponent(id)}`),
  verify: (): Promise<ApiResult<VerifyResponse>> =>
    call(verifyResponse, "/receipts/verify", { method: "POST" }),
  approve: (id: string, key: string): Promise<ApiResult<MemberDecisionResponse>> =>
    call(memberDecisionResponse, `/intents/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: {},
      idempotencyKey: key,
    }),
  reject: (id: string, key: string, reason: string): Promise<ApiResult<MemberDecisionResponse>> =>
    call(memberDecisionResponse, `/intents/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: { reason },
      idempotencyKey: key,
    }),
};
