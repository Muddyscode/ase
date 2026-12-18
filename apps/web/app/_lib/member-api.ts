import {
  accountResponse,
  adminApproveResponse,
  adminOverviewResponse,
  adminRequestsResponse,
  adminSandboxesResponse,
  adminSettingsResponse,
  agentsResponse,
  errorResponse,
  newKeyResponse,
  okResponse,
  type AccountResponse,
  type AdminOverviewResponse,
  type AdminRequestsResponse,
  type AdminSandboxesResponse,
  type AgentsResponse,
  type NewKeyResponse,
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
  v1,
} from "@ase/contracts";
import { connection } from "next/server";
import { cache } from "react";
import type { z } from "zod";
import { readConfig, type DashboardConfig } from "./settings";
import { supabaseServer } from "./supabase-server";

/**
 * The website's only way to the Àṣẹ API, on the server. It forwards the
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

/** `path` is under /v1, for example "/member/me" or "/admin/overview". */
async function call<S extends z.ZodType>(
  schema: S,
  path: string,
  init: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    idempotencyKey?: string;
    /** Names the workspace for the rebuild's routes (ADR 0018). */
    workspaceId?: string;
  } = {},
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
  if (init.workspaceId !== undefined) headers[v1.WORKSPACE_HEADER] = init.workspaceId;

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
  me: (): Promise<ApiResult<MeResponse>> => call(meResponse, "/member/me"),
  inbox: (after?: string): Promise<ApiResult<InboxResponse>> =>
    call(
      inboxResponse,
      `/member/inbox?limit=50${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`,
    ),
  intent: (id: string): Promise<ApiResult<IntentDetailResponse>> =>
    call(intentDetailResponse, `/member/intents/${encodeURIComponent(id)}`),
  receipt: (id: string): Promise<ApiResult<ReceiptResponse>> =>
    call(receiptResponse, `/member/receipts/${encodeURIComponent(id)}`),
  verify: (): Promise<ApiResult<VerifyResponse>> =>
    call(verifyResponse, "/member/receipts/verify", { method: "POST" }),
  approve: (id: string, key: string): Promise<ApiResult<MemberDecisionResponse>> =>
    call(memberDecisionResponse, `/member/intents/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: {},
      idempotencyKey: key,
    }),
  reject: (id: string, key: string, reason: string): Promise<ApiResult<MemberDecisionResponse>> =>
    call(memberDecisionResponse, `/member/intents/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: { reason },
      idempotencyKey: key,
    }),
  agents: (): Promise<ApiResult<AgentsResponse>> => call(agentsResponse, "/member/agents"),
  /** Makes a new key. The old one stops working at once; this one is shown once. */
  newKey: (agentId: string): Promise<ApiResult<NewKeyResponse>> =>
    call(newKeyResponse, `/member/agents/${encodeURIComponent(agentId)}/key`, {
      method: "POST",
      body: {},
    }),
};

/** Who the signed-in person is. Asked once per request, however many parts of the page need it. */
const account = cache((): Promise<ApiResult<AccountResponse>> => call(accountResponse, "/account"));

export const accountApi = {
  get: account,
  requestAccess: (body: {
    name: string;
    building: string;
    company?: string;
  }): Promise<ApiResult<AccountResponse>> =>
    call(accountResponse, "/account/access-request", { method: "POST", body }),
};

export type RequestStatus = "pending" | "approved" | "rejected";

/** The admin console. The API checks the operator table on every call. */
export const adminApi = {
  overview: (): Promise<ApiResult<AdminOverviewResponse>> =>
    call(adminOverviewResponse, "/admin/overview"),
  requests: (status: RequestStatus): Promise<ApiResult<AdminRequestsResponse>> =>
    call(adminRequestsResponse, `/admin/requests?status=${status}`),
  approve: (id: string) =>
    call(adminApproveResponse, `/admin/requests/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: {},
    }),
  reject: (id: string, note: string | null) =>
    call(okResponse, `/admin/requests/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: note === null ? {} : { note },
    }),
  sandboxes: (): Promise<ApiResult<AdminSandboxesResponse>> =>
    call(adminSandboxesResponse, "/admin/sandboxes"),
  sandbox: (id: string, action: "pause" | "resume" | "remove") =>
    call(okResponse, `/admin/sandboxes/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: {},
    }),
  limit: (id: string, limit: number) =>
    call(okResponse, `/admin/sandboxes/${encodeURIComponent(id)}/limit`, {
      method: "POST",
      body: { limit },
    }),
  settings: (body: { limitMicroUsd?: number; checksEnabled?: boolean }) =>
    call(adminSettingsResponse, "/admin/settings", { method: "POST", body }),
};

export type WorkspaceResponse = z.infer<typeof v1.workspaceResponse>;
export type CreateInvitationResponse = z.infer<typeof v1.createInvitationResponse>;
export type InvitationBody = z.input<typeof v1.createInvitationRequest>;

/** The rebuild's workspace routes. Each call names the workspace it is for. */
export const workspaceApi = {
  get: (workspaceId: string): Promise<ApiResult<WorkspaceResponse>> =>
    call(v1.workspaceResponse, "/workspace", { workspaceId }),
  /** Screens 39 to 45, sent once at the end. The API refuses a second time. */
  onboard: (
    workspaceId: string,
    body: z.input<typeof v1.onboardingRequest>,
  ): Promise<ApiResult<WorkspaceResponse>> =>
    call(v1.workspaceResponse, "/workspace/onboarding", { method: "POST", body, workspaceId }),
  /** Owners only. The answer holds the join link once, because invitations are not emailed yet. */
  invite: (
    workspaceId: string,
    body: InvitationBody,
  ): Promise<ApiResult<CreateInvitationResponse>> =>
    call(v1.createInvitationResponse, "/invitations", { method: "POST", body, workspaceId }),
  /** The homes' figures (unit 38): paid this week or month, and what is open now. */
  summary: (
    workspaceId: string,
    period: "week" | "month",
  ): Promise<ApiResult<v1.PaymentsSummaryResponse>> =>
    call(v1.paymentsSummaryResponse, `/payments/summary?period=${period}`, { workspaceId }),
  payments: (
    workspaceId: string,
    query: {
      state?: (typeof v1.paymentsQuery.shape.state)["_output"];
      currency?: "NGN" | "USD";
      from?: string;
      to?: string;
      limit?: number;
    } = {},
  ): Promise<ApiResult<v1.PaymentsResponse>> => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v));
    const tail = q.size === 0 ? "" : `?${q.toString()}`;
    return call(v1.paymentsResponse, `/payments${tail}`, { workspaceId });
  },
  /** Payments waiting for this person, with the step they would take. */
  approvals: (workspaceId: string): Promise<ApiResult<v1.ApprovalsResponse>> =>
    call(v1.approvalsResponse, "/approvals", { workspaceId }),
  payees: (workspaceId: string): Promise<ApiResult<v1.PayeesResponse>> =>
    call(v1.payeesResponse, "/payees", { workspaceId }),
  /** Owners only (rule 20). The answer is the new pause state. */
  pause: (
    workspaceId: string,
    until: (typeof v1.PAUSE_FOR)[number],
  ): Promise<ApiResult<WorkspaceResponse["pause"]>> =>
    call(v1.pauseState, "/workspace/pause", { method: "POST", body: { for: until }, workspaceId }),
  resume: (workspaceId: string): Promise<ApiResult<WorkspaceResponse["pause"]>> =>
    call(v1.pauseState, "/workspace/resume", { method: "POST", workspaceId }),
  /** Screen 60: this person's notices, newest first, and how many are unread. */
  notifications: (workspaceId: string, limit = 50): Promise<ApiResult<v1.NotificationsResponse>> =>
    call(v1.notificationsResponse, `/notifications?limit=${limit}`, { workspaceId }),
  markRead: (
    workspaceId: string,
    body: v1.MarkReadRequest,
  ): Promise<ApiResult<v1.MarkReadResponse>> =>
    call(v1.markReadResponse, "/notifications/read", { method: "POST", body, workspaceId }),
  preferences: (workspaceId: string): Promise<ApiResult<v1.NotificationPreferences>> =>
    call(v1.notificationPreferences, "/notification-preferences", { workspaceId }),
  setPreferences: (
    workspaceId: string,
    body: v1.NotificationPreferences,
  ): Promise<ApiResult<v1.NotificationPreferences>> =>
    call(v1.notificationPreferences, "/notification-preferences", {
      method: "PUT",
      body,
      workspaceId,
    }),
};

/**
 * The person's workspace and role, once per request. Null for an operator
 * with no workspace, or when the API could not say.
 */
export const currentWorkspace = cache(
  async (): Promise<{ workspace: WorkspaceResponse; role: v1.Membership["role"] } | null> => {
    const account = await accountApi.get();
    if (!account.ok || account.value.membership === null) return null;
    const { workspaceId, role } = account.value.membership;
    const workspace = await workspaceApi.get(workspaceId);
    return workspace.ok ? { workspace: workspace.value, role } : null;
  },
);
