/**
 * Monnify bank transfers (disbursements), the first real sandbox rail
 * (ADR 0004, ADR 0009). The only code in Àṣẹ that speaks Monnify.
 *
 * Monnify's developer docs refuse automated reads, so the behaviour below
 * was observed on the sandbox on 2026-12-08 (ADR 0009, amendment 8):
 *   - POST /api/v1/auth/login with Basic auth gives a bearer token, 3,599 s.
 *   - POST /api/v2/disbursements/single needs destinationAccountName (D01
 *     without it). Amounts are naira with kobo as decimals, not kobo.
 *   - Sending a reference again is refused: D05 "Supplied reference already
 *     exists!". That means an earlier send reached Monnify: unknown, never
 *     failed.
 *   - GET /api/v2/disbursements/single/summary?reference= for an unknown
 *     reference: HTTP 404, D02.
 *   - With two-factor on, a new transfer waits in PENDING_AUTHORIZATION.
 *   - GET /api/v2/disbursements/account/validate (v1 is retired).
 *
 * The safety rule: only SUCCESS is success, only FAILED and REVERSED are
 * failure. Every other status, and every answer we cannot read, is unknown,
 * which the use case keeps asking about and never sends again.
 */
import type {
  PayoutRequest,
  PayoutResult,
  ProviderHealth,
  ResolvedAccount,
  TransferAdapter,
} from "@ase/application";
import { parseDecimal, toDecimalString, type ProviderId } from "@ase/domain";

export interface MonnifyConfig {
  readonly id: ProviderId;
  /** e.g. https://sandbox.monnify.com */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly secretKey: string;
  /** The wallet transfers are paid from. */
  readonly walletAccountNumber: string;
  /** Injected for tests; the global fetch otherwise. */
  readonly fetch?: typeof fetch;
  /** Milliseconds since the epoch; Date.now otherwise. */
  readonly now?: () => number;
}

/** Statuses observed or named by Monnify that mean money did not stay out. */
const FAILED_STATUSES = new Set(["FAILED", "REVERSED"]);
/** Refresh the token this long before Monnify says it expires. */
const TOKEN_MARGIN_MS = 60_000;
const NARRATION_MAX = 100;

interface Envelope {
  readonly requestSuccessful?: unknown;
  readonly responseMessage?: unknown;
  readonly responseCode?: unknown;
  readonly responseBody?: unknown;
}

interface Reply {
  readonly http: number;
  readonly envelope: Envelope | null;
  /** The raw text, for reading amounts without a float. */
  readonly text: string;
}

const UNKNOWN: PayoutResult = { status: "unknown" };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** "5.0E+9" -> "5000000000", "100.00" -> "100.00"; null if it is not a plain number. */
export function plainDecimal(text: string): string | null {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text.trim());
  if (m === null) return null;
  const [, sign = "", whole = "", fraction = "", exp = "0"] = m;
  const shift = Number.parseInt(exp, 10);
  if (Math.abs(shift) > 30) return null;
  let digits = whole + fraction;
  let point = whole.length + shift;
  if (point < 0) {
    digits = "0".repeat(-point) + digits;
    point = 0;
  }
  if (point > digits.length) digits = digits + "0".repeat(point - digits.length);
  const intPart = digits.slice(0, point).replace(/^0+(?=\d)/, "") || "0";
  const fracPart = digits.slice(point).replace(/0+$/, "");
  return `${sign}${intPart}${fracPart === "" ? "" : `.${fracPart}`}`;
}

/** Reads a numeric JSON field from the raw text, so no float is ever involved. */
function rawNumber(text: string, field: string): string | null {
  const m = new RegExp(`"${field}"\\s*:\\s*(-?[0-9.]+(?:[eE][+-]?[0-9]+)?)`).exec(text);
  return m?.[1] ?? null;
}

/** Monnify allows letters, digits, spaces and a few marks in a narration. */
function cleanNarration(text: string): string {
  const cleaned = text
    .replace(/[^A-Za-z0-9 .,\-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned === "" ? "Ase payout" : cleaned).slice(0, NARRATION_MAX);
}

export function monnifyTransfers(config: MonnifyConfig): TransferAdapter {
  const doFetch = config.fetch ?? fetch;
  const now = config.now ?? Date.now;
  const base = config.baseUrl.replace(/\/+$/, "");
  let token: { value: string; expiresAt: number } | null = null;

  async function call(
    method: "GET" | "POST",
    path: string,
    body: string | null,
    deadlineMs: number,
    auth: string,
  ): Promise<Reply> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: auth,
        Accept: "application/json",
        ...(body === null ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === null ? {} : { body }),
      signal: AbortSignal.timeout(deadlineMs),
    });
    const text = await res.text();
    let envelope: Envelope | null;
    try {
      const parsed: unknown = JSON.parse(text);
      envelope = isRecord(parsed) ? parsed : null;
    } catch {
      envelope = null;
    }
    return { http: res.status, envelope, text };
  }

  async function bearer(deadlineMs: number, fresh: boolean): Promise<string> {
    if (!fresh && token !== null && token.expiresAt - TOKEN_MARGIN_MS > now()) {
      return `Bearer ${token.value}`;
    }
    const basic = Buffer.from(`${config.apiKey}:${config.secretKey}`).toString("base64");
    const reply = await call("POST", "/api/v1/auth/login", "", deadlineMs, `Basic ${basic}`);
    const body = reply.envelope?.responseBody;
    const value = isRecord(body) ? str(body["accessToken"]) : null;
    const expiresIn = isRecord(body) ? body["expiresIn"] : null;
    if (reply.http !== 200 || value === null || typeof expiresIn !== "number") {
      throw new Error(`Monnify login failed (HTTP ${reply.http})`);
    }
    token = { value, expiresAt: now() + expiresIn * 1_000 };
    return `Bearer ${value}`;
  }

  /** An authorised call; a rejected token is renewed once. */
  async function authed(
    method: "GET" | "POST",
    path: string,
    body: string | null,
    deadlineMs: number,
  ): Promise<Reply> {
    const started = now();
    const first = await call(method, path, body, deadlineMs, await bearer(deadlineMs, false));
    if (first.http !== 401) return first;
    // A 401 is refused before any work, so asking again is safe; for a
    // transfer, Monnify's duplicate-reference check (D05) also stands guard.
    const left = Math.max(1, deadlineMs - (now() - started));
    return call(method, path, body, left, await bearer(left, true));
  }

  /** What a transfer's status field says. */
  function fromStatus(body: unknown): PayoutResult {
    if (!isRecord(body)) return UNKNOWN;
    const status = str(body["status"]);
    if (status === "SUCCESS") {
      return { status: "succeeded", providerRef: str(body["transactionReference"]) };
    }
    if (status !== null && FAILED_STATUSES.has(status)) {
      const why = str(body["transactionDescription"]) ?? str(body["comment"]) ?? status;
      return { status: "failed", retryable: false, reason: `Monnify ${status}: ${why}` };
    }
    return UNKNOWN; // PENDING, PENDING_AUTHORIZATION and anything new
  }

  return {
    id: config.id,

    async resolveAccount(bankCode, accountNumber): Promise<ResolvedAccount | null> {
      const q = new URLSearchParams({ accountNumber, bankCode });
      const reply = await authed(
        "GET",
        `/api/v2/disbursements/account/validate?${q.toString()}`,
        null,
        10_000,
      );
      const body = reply.envelope?.responseBody;
      const name = isRecord(body) ? str(body["accountName"]) : null;
      if (reply.http === 200 && reply.envelope?.requestSuccessful === true && name !== null) {
        return { accountName: name };
      }
      if (reply.http >= 500) throw new Error(`Monnify name enquiry failed (HTTP ${reply.http})`);
      return null;
    },

    async sendTransfer(req: PayoutRequest, _idempotencyKey, deadlineMs): Promise<PayoutResult> {
      if (req.target.kind !== "bank_account" || req.amount.currency !== "NGN") {
        return {
          status: "failed",
          retryable: false,
          reason: "Monnify pays NGN bank accounts only",
        };
      }
      // The amount goes in as its exact decimal text, never through a float.
      const body = JSON.stringify({
        amount: "__AMOUNT__",
        reference: req.reference,
        narration: cleanNarration(req.narration),
        destinationBankCode: req.target.bankCode,
        destinationAccountNumber: req.target.accountNumber,
        destinationAccountName: req.target.accountName,
        currency: "NGN",
        sourceAccountNumber: config.walletAccountNumber,
      }).replace('"__AMOUNT__"', toDecimalString(req.amount));
      let reply: Reply;
      try {
        reply = await authed("POST", "/api/v2/disbursements/single", body, deadlineMs);
      } catch {
        return UNKNOWN; // timeout, network, or login trouble: it may have gone
      }
      const code = str(reply.envelope?.responseCode);
      if (reply.http === 200 && reply.envelope?.requestSuccessful === true) {
        return fromStatus(reply.envelope.responseBody);
      }
      // An earlier send with this reference reached Monnify. Never "failed".
      if (code === "D05") return UNKNOWN;
      if (reply.http >= 400 && reply.http < 500 && reply.http !== 408 && reply.http !== 429) {
        const message = str(reply.envelope?.responseMessage) ?? `HTTP ${reply.http}`;
        return {
          status: "failed",
          retryable: false,
          reason: `Monnify refused: ${code ?? "?"} ${message}`,
        };
      }
      return UNKNOWN; // 5xx, 408, 429, or a body we cannot read
    },

    async getTransfer(reference, deadlineMs): Promise<PayoutResult> {
      const q = new URLSearchParams({ reference });
      let reply: Reply;
      try {
        reply = await authed(
          "GET",
          `/api/v2/disbursements/single/summary?${q.toString()}`,
          null,
          deadlineMs,
        );
      } catch {
        return UNKNOWN;
      }
      if (reply.http === 200 && reply.envelope?.requestSuccessful === true) {
        return fromStatus(reply.envelope.responseBody);
      }
      // Not found. The use case believes this only once the attempt is old
      // enough (NOT_FOUND_TRUSTED_AFTER_MS); until then it asks again.
      if (reply.http === 404 && str(reply.envelope?.responseCode) === "D02") {
        return {
          status: "failed",
          retryable: false,
          reason: "Monnify has no transfer with this reference",
        };
      }
      return UNKNOWN;
    },

    async getHealth(): Promise<ProviderHealth> {
      const q = new URLSearchParams({ accountNumber: config.walletAccountNumber });
      try {
        const reply = await authed(
          "GET",
          `/api/v2/disbursements/wallet-balance?${q.toString()}`,
          null,
          5_000,
        );
        const raw = reply.http === 200 ? rawNumber(reply.text, "availableBalance") : null;
        const plain = raw === null ? null : plainDecimal(raw);
        return { headroomMinor: plain === null ? null : parseDecimal(plain, "NGN").minor };
      } catch {
        return { headroomMinor: null };
      }
    },
  };
}
