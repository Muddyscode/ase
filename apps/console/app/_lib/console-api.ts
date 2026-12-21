import { accountResponse, errorResponse, v1, type AccountResponse } from "@ase/contracts";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import type { z } from "zod";
import { CONSOLE_COOKIE, readConfig, sessionIdFrom, type ConsoleConfig } from "./settings";
import { supabaseServer } from "./supabase-server";

/**
 * The console's only way to the Àṣẹ API, on the server. It forwards the
 * operator's Supabase access token and the console session's id; the API
 * checks both on every call (operator, aal2, a live session of their own)
 * and writes the action log. This file decides nothing.
 */

export type ApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      /** 0 when the API could not be reached at all. */
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

const TIMEOUT_MS = 8_000;

interface Init {
  readonly method?: "GET" | "POST" | "PUT";
  readonly body?: unknown;
  /** Sends X-Console-Session; every console route but starting one needs it. */
  readonly session?: string;
  /** Use this token instead of the cookie's, right after a verify. */
  readonly token?: string;
}

async function accessToken(config: ConsoleConfig): Promise<string | null> {
  const supabase = await supabaseServer(config);
  // Reads the cookie without asking Supabase. Safe because nothing here
  // trusts it: the API verifies the signature and the aal claim.
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

const problem = (status: number, code: string, message: string) =>
  ({ ok: false, status, code, message }) as const;

/** `path` is under /v1. A null schema means the answer has no body (204). */
async function call<S extends z.ZodType = z.ZodNull>(
  schema: S | null,
  path: string,
  init: Init = {},
): Promise<ApiResult<z.infer<S>>> {
  await connection();
  const config = readConfig();
  if (config === null) return problem(0, "not_configured", "The console is not configured.");
  const token = init.token ?? (await accessToken(config));
  if (token === null) return problem(401, "unauthorized", "Sign in again.");

  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (init.session !== undefined) headers[v1.CONSOLE_SESSION_HEADER] = init.session;
  if (init.body !== undefined) headers["content-type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/v1${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return problem(0, "unreachable", "Àṣẹ did not answer. Try again.");
  }

  let json: unknown = null;
  try {
    json = res.status === 204 ? null : await res.json();
  } catch {
    // Not JSON: handled below.
  }
  if (res.ok) {
    if (schema === null) return { ok: true, value: null as z.infer<S> };
    const parsed = schema.safeParse(json);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : problem(res.status, "bad_answer", "Àṣẹ sent an answer this page does not understand.");
  }
  const err = errorResponse.safeParse(json);
  return err.success
    ? problem(res.status, err.data.error.code, err.data.error.message)
    : problem(res.status, "internal", "Something went wrong. Try again.");
}

/** The console session id from the cookie, or null. */
export async function consoleSession(): Promise<string | null> {
  const jar = await cookies();
  return sessionIdFrom(jar.get(CONSOLE_COOKIE)?.value);
}

/**
 * For pages: the session id, or off to the code step. No session cookie
 * means this browser has not finished signing in to the console.
 */
export async function requireSession(): Promise<string> {
  const id = await consoleSession();
  if (id === null) redirect("/sign-in/code");
  return id;
}

/**
 * Turns a failed console call into where the operator should be. An ended
 * session or a token without the code goes back through sign-in; anyone
 * the API says is not an operator sees the same Not found as a wrong
 * address (rule 48). Anything else is shown on the page.
 */
export function settle<T>(out: ApiResult<T>): T | { readonly error: string } {
  if (out.ok) return out.value;
  if (out.status === 401) redirect("/auth/ended");
  if (out.status === 403) notFound();
  return { error: out.message };
}

export const isError = (x: unknown): x is { readonly error: string } =>
  typeof x === "object" && x !== null && "error" in x && Object.keys(x).length === 1;

const id = (s: string) => encodeURIComponent(s);

export const personApi = {
  /** Who is signed in, and whether they are an operator. Any aal. */
  account: (): Promise<ApiResult<AccountResponse>> => call(accountResponse, "/account"),
};

export const sessionsApi = {
  start: (token: string) =>
    call(v1.consoleSessionResponse, "/console/sessions", { method: "POST", body: {}, token }),
  end: (session: string) =>
    call(null, "/console/sessions/current/end", { method: "POST", body: {}, session }),
};

/** Every console read and write. Each one needs the session id. */
export const consoleApi = (session: string) => ({
  overview: () => call(v1.consoleOverviewResponse, "/console/overview", { session }),

  sandboxRequests: (status: (typeof v1.SANDBOX_REQUEST_STATUSES)[number]) =>
    call(v1.consoleSandboxRequestsResponse, `/console/sandbox-requests?status=${status}`, {
      session,
    }),
  approveSandbox: (requestId: string) =>
    call(v1.consoleSandboxApproveResponse, `/console/sandbox-requests/${id(requestId)}/approve`, {
      method: "POST",
      body: {},
      session,
    }),
  rejectSandbox: (requestId: string, note: string | null) =>
    call(null, `/console/sandbox-requests/${id(requestId)}/reject`, {
      method: "POST",
      body: note === null ? {} : { note },
      session,
    }),

  sandboxes: () => call(v1.consoleSandboxesResponse, "/console/sandboxes", { session }),
  sandbox: (workspaceId: string, action: "pause" | "resume" | "remove") =>
    call(null, `/console/sandboxes/${id(workspaceId)}/${action}`, {
      method: "POST",
      body: {},
      session,
    }),
  sandboxLimit: (workspaceId: string, dailyLimit: number) =>
    call(null, `/console/sandboxes/${id(workspaceId)}/limit`, {
      method: "POST",
      body: { dailyLimit },
      session,
    }),

  claude: () => call(v1.consoleClaudeResponse, "/console/claude", { session }),
  setClaude: (body: { monthlyLimitCents?: bigint; checksEnabled?: boolean }) =>
    call(v1.consoleClaudeResponse, "/console/claude", {
      method: "PUT",
      body: {
        ...(body.monthlyLimitCents === undefined
          ? {}
          : { monthlyLimit: { minor: body.monthlyLimitCents.toString(), currency: "USD" } }),
        ...(body.checksEnabled === undefined ? {} : { checksEnabled: body.checksEnabled }),
      },
      session,
    }),

  workspaces: (before?: string) =>
    call(v1.consoleWorkspacesResponse, `/console/workspaces${page(before)}`, { session }),

  keyRequests: (status: "waiting" | "approved" | "rejected", before?: string) =>
    call(
      v1.consoleKeyRequestsResponse,
      `/console/key-requests?status=${status}${before === undefined ? "" : `&before=${id(before)}`}`,
      { session },
    ),
  approveKey: (requestId: string, body: { workspaceId?: string; note?: string }) =>
    call(null, `/console/key-requests/${id(requestId)}/approve`, {
      method: "POST",
      body,
      session,
    }),
  rejectKey: (requestId: string, reason: string) =>
    call(null, `/console/key-requests/${id(requestId)}/reject`, {
      method: "POST",
      body: { reason },
      session,
    }),

  plans: () => call(v1.consolePlansResponse, "/console/plans", { session }),
  setPlan: (
    audience: (typeof v1.AUDIENCES)[number],
    body: { monthlyKobo: bigint; feeKobo: bigint; reason: string },
  ) =>
    call(v1.planResponse, `/console/plans/${id(audience)}`, {
      method: "PUT",
      body: {
        monthlyPrice: { minor: body.monthlyKobo.toString(), currency: "NGN" },
        perPaymentFee: { minor: body.feeKobo.toString(), currency: "NGN" },
        reason: body.reason,
      },
      session,
    }),

  paymentCounts: (days: 1 | 7 | 30) =>
    call(v1.consolePaymentCountsResponse, `/console/payments/counts?days=${days}`, { session }),
  payments: (filter: {
    workspaceId?: string;
    stage?: (typeof v1.CONSOLE_PAYMENT_STAGES)[number];
    before?: string;
  }) => {
    const q = new URLSearchParams();
    if (filter.workspaceId !== undefined) q.set("workspaceId", filter.workspaceId);
    if (filter.stage !== undefined) q.set("stage", filter.stage);
    if (filter.before !== undefined) q.set("before", filter.before);
    const qs = q.toString();
    return call(v1.consolePaymentsResponse, `/console/payments${qs === "" ? "" : `?${qs}`}`, {
      session,
    });
  },
  /** Shows the amount and the payee; the API logs the reason first. */
  openPayment: (paymentId: string, reason: string) =>
    call(v1.consoleOpenedPaymentResponse, `/console/payments/${id(paymentId)}/open`, {
      method: "POST",
      body: { reason },
      session,
    }),

  actions: (before?: string) =>
    call(v1.consoleActionsResponse, `/console/actions${page(before)}`, { session }),
});

const page = (before?: string) => (before === undefined ? "" : `?before=${id(before)}`);
