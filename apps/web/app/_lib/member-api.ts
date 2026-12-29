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
  paymentDetailResponse,
  meResponse,
  memberDecisionResponse,
  receiptResponse,
  verifyResponse,
  type InboxResponse,
  type IntentDetailResponse,
  type PaymentDetailResponse,
  type MeResponse,
  type MemberDecisionResponse,
  type ReceiptResponse,
  type VerifyResponse,
  v1,
} from "@ase/contracts";
import { connection } from "next/server";
import { cache } from "react";
import { z } from "zod";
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
export type MemberItem = z.infer<typeof v1.memberItem>;
export type InvitationsResponse = z.infer<typeof v1.invitationsResponse>;
export type InvitationItem = z.infer<typeof v1.invitationItem>;
export type MandateVersion = z.infer<typeof v1.mandateVersion>;
export type MandateItem = z.infer<typeof v1.mandateItem>;

/** A 204 answer: the body is empty, which reads as null. */
const NO_CONTENT = z.null();
export type CreateInvitationResponse = z.infer<typeof v1.createInvitationResponse>;
export type InvitationBody = z.input<typeof v1.createInvitationRequest>;

/** The rebuild's workspace routes. Each call names the workspace it is for. */
export const workspaceApi = {
  /** Every workspace the person is in, with their approval limit where they have one. */
  me: (): Promise<ApiResult<v1.MeV1Response>> => call(v1.meV1Response, "/me"),
  /** Screen 31. Owners only; the audience can't change after the first live payment (rule 3). */
  patch: (
    workspaceId: string,
    body: z.input<typeof v1.patchWorkspaceRequest>,
  ): Promise<ApiResult<WorkspaceResponse>> =>
    call(v1.workspaceResponse, "/workspace", { method: "PATCH", body, workspaceId }),
  /** Screen 51. Owners and finance viewers only. */
  plan: (workspaceId: string): Promise<ApiResult<v1.PlanResponse>> =>
    call(v1.planResponse, "/plan", { workspaceId }),
  invoices: (workspaceId: string): Promise<ApiResult<v1.InvoicesResponse>> =>
    call(v1.invoicesResponse, "/invoices?limit=24", { workspaceId }),
  get: (workspaceId: string): Promise<ApiResult<WorkspaceResponse>> =>
    call(v1.workspaceResponse, "/workspace", { workspaceId }),
  /** Screens 39 to 45, sent once at the end. The API refuses a second time. */
  onboard: (
    workspaceId: string,
    body: z.input<typeof v1.onboardingRequest>,
  ): Promise<ApiResult<v1.OnboardingResponse>> =>
    call(v1.onboardingResponse, "/workspace/onboarding", { method: "POST", body, workspaceId }),
  /** Owners of a sandbox only. Fills the pretend balance back up; a repeat adds nothing. */
  refillSandbox: (workspaceId: string): Promise<ApiResult<v1.RefillSandboxResponse>> =>
    call(v1.refillSandboxResponse, "/workspace/sandbox/refill", { method: "POST", workspaceId }),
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
  /** Screen 24: one payment's whole story and its receipt. Not for developers. */
  payment: (workspaceId: string, id: string): Promise<ApiResult<PaymentDetailResponse>> =>
    call(paymentDetailResponse, `/payments/${encodeURIComponent(id)}`, { workspaceId }),
  /** Screen 24: checks this payment's sealed entries, signatures and links. */
  verifyReceipt: (workspaceId: string, id: string): Promise<ApiResult<v1.ReceiptVerifyResponse>> =>
    call(v1.receiptVerifyResponse, `/receipts/${encodeURIComponent(id)}/verify`, { workspaceId }),
  /** Payments waiting for this person, with the step they would take. */
  approvals: (workspaceId: string): Promise<ApiResult<v1.ApprovalsResponse>> =>
    call(v1.approvalsResponse, "/approvals", { workspaceId }),
  payees: (workspaceId: string): Promise<ApiResult<v1.PayeesResponse>> =>
    call(v1.payeesResponse, "/payees", { workspaceId }),
  /** Owners and payers. The bank's name check runs before anything is saved. */
  addPayee: (
    workspaceId: string,
    body: z.input<typeof v1.createPayeeRequest>,
  ): Promise<ApiResult<v1.PayeeItem>> =>
    call(v1.payeeItem, "/payees", { method: "POST", body, workspaceId }),
  /** New bank details make a new payee, held for 24 hours (rule 13). */
  changePayee: (
    workspaceId: string,
    payeeId: string,
    body: z.input<typeof v1.patchPayeeRequest>,
  ): Promise<ApiResult<v1.PayeeItem>> =>
    call(v1.payeeItem, `/payees/${encodeURIComponent(payeeId)}`, {
      method: "PATCH",
      body,
      workspaceId,
    }),
  /** Screen 50. Anyone in the workspace. */
  ladder: (workspaceId: string): Promise<ApiResult<v1.Ladder>> =>
    call(v1.ladder, "/ladder", { workspaceId }),
  /** Owners only. Each save is a new version of the ladder. */
  putLadder: (
    workspaceId: string,
    body: z.input<typeof v1.putLadderRequest>,
  ): Promise<ApiResult<v1.Ladder>> =>
    call(v1.ladder, "/ladder", { method: "PUT", body, workspaceId }),
  /** Screen 27: the workspace's agents, with live keys and last use. Not developers. */
  connectedAgents: (workspaceId: string): Promise<ApiResult<v1.AgentsResponse>> =>
    call(v1.agentsResponse, "/agents", { workspaceId }),
  /** Owners only: stops every key the agent holds, at once. */
  disconnectAgent: (workspaceId: string, agentId: string): Promise<ApiResult<v1.AgentItem>> =>
    call(v1.agentItem, `/agents/${encodeURIComponent(agentId)}/disconnect`, {
      method: "POST",
      workspaceId,
    }),
  /** Screens 25 and 26: each agent's rule set per currency. Not developers. */
  mandates: (workspaceId: string): Promise<ApiResult<v1.MandatesResponse>> =>
    call(v1.mandatesResponse, "/mandates", { workspaceId }),
  /** Owners only. `id` is the current version; a stale one is refused (409). */
  putMandate: (
    workspaceId: string,
    id: string,
    body: z.input<typeof v1.putMandateRequest>,
  ): Promise<ApiResult<MandateVersion>> =>
    call(v1.mandateVersion, `/mandates/${encodeURIComponent(id)}`, {
      method: "PUT",
      body,
      workspaceId,
    }),
  /** Screen 49. Anyone in the workspace; only owners see emails. */
  members: (workspaceId: string): Promise<ApiResult<v1.MembersResponse>> =>
    call(v1.membersResponse, "/members", { workspaceId }),
  /** Owners only. The API keeps at least one owner (rule 6) and a household's shape (rule 9). */
  setMember: (
    workspaceId: string,
    userId: string,
    body: z.input<typeof v1.patchMemberRequest>,
  ): Promise<ApiResult<MemberItem>> =>
    call(v1.memberItem, `/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body,
      workspaceId,
    }),
  removeMember: (workspaceId: string, userId: string): Promise<ApiResult<null>> =>
    call(NO_CONTENT, `/members/${encodeURIComponent(userId)}`, { method: "DELETE", workspaceId }),
  /** Owners only: invitations not yet used. */
  invitations: (workspaceId: string): Promise<ApiResult<InvitationsResponse>> =>
    call(v1.invitationsResponse, "/invitations", { workspaceId }),
  revokeInvitation: (workspaceId: string, id: string): Promise<ApiResult<null>> =>
    call(NO_CONTENT, `/invitations/${encodeURIComponent(id)}`, { method: "DELETE", workspaceId }),
  /** Owners only (rule 20). The answer is the new pause state. */
  pause: (
    workspaceId: string,
    until: (typeof v1.PAUSE_FOR)[number],
  ): Promise<ApiResult<WorkspaceResponse["pause"]>> =>
    call(v1.pauseState, "/workspace/pause", { method: "POST", body: { for: until }, workspaceId }),
  resume: (workspaceId: string): Promise<ApiResult<WorkspaceResponse["pause"]>> =>
    call(v1.pauseState, "/workspace/resume", { method: "POST", workspaceId }),
  /** Runway: the newest typed balance per currency and how long it lasts (unit 45). */
  balances: (workspaceId: string): Promise<ApiResult<v1.BalancesResponse>> =>
    call(v1.balancesResponse, "/balances", { workspaceId }),
  typeBalance: (
    workspaceId: string,
    body: v1.TypeBalanceRequest,
  ): Promise<ApiResult<v1.BalanceItem>> =>
    call(v1.balanceItem, "/balances", { method: "POST", body, workspaceId }),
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
  /** Screen 31: repeating payments. Everyone but developers reads them (rule 14). */
  repeating: (workspaceId: string): Promise<ApiResult<v1.RepeatingResponse>> =>
    call(v1.repeatingResponse, "/repeating-payments", { workspaceId }),
  /** Owners only (rule 12). `approved` is false while it waits for a person. */
  setUpRepeating: (
    workspaceId: string,
    body: z.input<typeof v1.createRepeatingRequest>,
  ): Promise<ApiResult<v1.RepeatingSavedResponse>> =>
    call(v1.repeatingSavedResponse, "/repeating-payments", { method: "POST", body, workspaceId }),
  /** The owner or a trusted approver answers terms that wait (rules 3 and 12). */
  answerRepeating: (
    workspaceId: string,
    id: string,
    answer: "approve" | "decline",
  ): Promise<ApiResult<v1.RepeatingItem>> =>
    call(v1.repeatingItem, `/repeating-payments/${encodeURIComponent(id)}/answer`, {
      method: "POST",
      body: { answer },
      workspaceId,
    }),
  /** Rule 11: the owner or a trusted approver. Paused dates are skipped, not saved up. */
  moveRepeating: (
    workspaceId: string,
    id: string,
    move: "pause" | "resume" | "stop",
    confirmBankDetails = false,
  ): Promise<ApiResult<v1.RepeatingItem>> =>
    call(v1.repeatingItem, `/repeating-payments/${encodeURIComponent(id)}/${move}`, {
      method: "POST",
      body: move === "resume" && confirmBankDetails ? { confirmBankDetails: true } : {},
      workspaceId,
    }),
  /** Unit 61: an owner passes the hard limits that stop its next date, for that date only. */
  passRepeatingLimit: (workspaceId: string, id: string): Promise<ApiResult<v1.RepeatingItem>> =>
    call(v1.repeatingItem, `/repeating-payments/${encodeURIComponent(id)}/pass-limit`, {
      method: "POST",
      body: {},
      workspaceId,
    }),
};

/**
 * Developers (screens 29, 30, 53, 54; ADR 0018, 4.9). Owners and developers
 * only; a developer works with sandbox keys only, and webhooks only in a
 * sandbox workspace. A key or a signing secret comes back once, in the
 * answer that makes it, and is never stored here.
 */
export const developerApi = {
  keys: (workspaceId: string): Promise<ApiResult<v1.KeysResponse>> =>
    call(v1.keysResponse, "/keys", { workspaceId }),
  requests: (workspaceId: string): Promise<ApiResult<v1.KeyRequestsResponse>> =>
    call(v1.keyRequestsResponse, "/key-requests?limit=50", { workspaceId }),
  ask: (
    workspaceId: string,
    body: z.input<typeof v1.keyRequestBody>,
  ): Promise<ApiResult<v1.KeyRequestItem>> =>
    call(v1.keyRequestItem, "/key-requests", { method: "POST", body, workspaceId }),
  make: (
    workspaceId: string,
    requestId: string,
    body: z.input<typeof v1.newKeyBody>,
  ): Promise<ApiResult<v1.NewKeyResponse>> =>
    call(v1.newKeyResponse, `/key-requests/${encodeURIComponent(requestId)}/key`, {
      method: "POST",
      body,
      workspaceId,
    }),
  rotate: (workspaceId: string, keyId: string): Promise<ApiResult<v1.NewKeyResponse>> =>
    call(v1.newKeyResponse, `/keys/${encodeURIComponent(keyId)}/rotate`, {
      method: "POST",
      workspaceId,
    }),
  revoke: (workspaceId: string, keyId: string): Promise<ApiResult<v1.KeyItem>> =>
    call(v1.keyItem, `/keys/${encodeURIComponent(keyId)}/revoke`, {
      method: "POST",
      workspaceId,
    }),
  /** The workspace's agents, to choose which one holds a new key. */
  agents: (workspaceId: string): Promise<ApiResult<AgentsResponse>> =>
    call(agentsResponse, "/member/agents", { workspaceId }),
  webhooks: (workspaceId: string): Promise<ApiResult<v1.WebhookEndpointsResponse>> =>
    call(v1.webhookEndpointsResponse, "/webhook-endpoints", { workspaceId }),
  addWebhook: (
    workspaceId: string,
    body: z.input<typeof v1.createWebhookEndpointRequest>,
  ): Promise<ApiResult<v1.CreateWebhookEndpointResponse>> =>
    call(v1.createWebhookEndpointResponse, "/webhook-endpoints", {
      method: "POST",
      body,
      workspaceId,
    }),
  disableWebhook: (workspaceId: string, id: string): Promise<ApiResult<v1.WebhookEndpoint>> =>
    call(v1.webhookEndpoint, `/webhook-endpoints/${encodeURIComponent(id)}/disable`, {
      method: "POST",
      workspaceId,
    }),
  deliveries: (workspaceId: string, id: string): Promise<ApiResult<v1.WebhookDeliveriesResponse>> =>
    call(
      v1.webhookDeliveriesResponse,
      `/webhook-endpoints/${encodeURIComponent(id)}/deliveries?limit=10`,
      { workspaceId },
    ),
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

/**
 * Joining a workspace from an invitation link (rule 10). The person is
 * signed in but not yet a member, so no workspace is named.
 */
export const inviteApi = {
  accept: (token: string): Promise<ApiResult<z.infer<typeof v1.acceptInvitationResponse>>> =>
    call(v1.acceptInvitationResponse, "/invitations/accept", { method: "POST", body: { token } }),
};

/**
 * The consent screen's calls (ADR 0019 (a), screen 28). The person is
 * signed in; the API checks that they own the workspace they pick.
 */
export const oauthApi = {
  request: (id: string): Promise<ApiResult<v1.OAuthConsentResponse>> =>
    call(v1.oauthConsentResponse, `/oauth/requests/${encodeURIComponent(id)}`),
  approve: (
    id: string,
    body: { workspaceId: string; budgetCents: bigint; capCents: bigint },
  ): Promise<ApiResult<v1.OAuthRedirectResponse>> =>
    call(v1.oauthRedirectResponse, `/oauth/requests/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: {
        workspaceId: body.workspaceId,
        monthlyBudget: { minor: body.budgetCents.toString(), currency: "USD" },
        paymentCap: { minor: body.capCents.toString(), currency: "USD" },
      },
    }),
  deny: (id: string): Promise<ApiResult<v1.OAuthRedirectResponse>> =>
    call(v1.oauthRedirectResponse, `/oauth/requests/${encodeURIComponent(id)}/deny`, {
      method: "POST",
      body: {},
    }),
};
