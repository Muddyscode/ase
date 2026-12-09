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
 * The safety rule: only SUCCESS is success and only FAILED is failure.
 * REVERSED is a success that came back (ADR 0010, 2.6): the money returns to
 * the wallet once. Every other status, and every answer we cannot read, is
 * unknown, which the use case keeps asking about and never sends again.
 *
 * The fee comes from the `fee` field, as naira text; an unreadable fee is
 * left out and the whole reserve goes back.
 *
 * Webhooks (ADR 0010, 2.3) - NOT YET VERIFIED against a live delivery:
 * Monnify is understood to sign the raw body with HMAC-SHA512 under the
 * client secret key, hex in the `monnify-signature` header, and to send
 * { eventType, eventData: { reference, transactionReference, status, ... } }.
 * A disbursement event is only a hint: the worker asks the status endpoint,
 * so a misread body costs nothing but a re-query. A rejected delivery reports
 * its header names and body length (never values) so the first real one can
 * be checked against this.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  PayoutRequest,
  PayoutResult,
  ProviderHealth,
  ResolvedAccount,
  TransferAdapter,
  WebhookReceiver,
} from "@ase/application";
import { parseDecimal, toDecimalString, type Money, type ProviderId } from "@ase/domain";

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
  /** Told about a webhook whose signature did not check: header names and size only. */
  readonly onUnverifiedWebhook?: (info: {
    readonly headerNames: readonly string[];
    readonly bodyBytes: number;
  }) => void;
}

export const MONNIFY_SIGNATURE_HEADER = "monnify-signature";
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

/** A fee as naira text; null if it is missing, negative or unreadable. */
function feeFrom(text: string): Money | null {
  const raw = rawNumber(text, "fee");
  const plain = raw === null ? null : plainDecimal(raw);
  if (plain === null || plain.startsWith("-")) return null;
  try {
    return parseDecimal(plain, "NGN");
  } catch {
    return null;
  }
}

/**
 * Monnify webhooks (unverified; see the header comment). The event key is
 * the event type with Monnify's own transaction reference: the same event
 * sent again has the same key, and a later reversal has a new one.
 */
export function monnifyWebhooks(
  secretKey: string,
  onUnverified?: MonnifyConfig["onUnverifiedWebhook"],
): WebhookReceiver {
  return {
    verify(rawBody, headers) {
      const given = headers[MONNIFY_SIGNATURE_HEADER]?.trim().toLowerCase();
      const want = createHmac("sha512", secretKey).update(rawBody, "utf8").digest();
      const ok =
        given !== undefined &&
        /^[0-9a-f]{128}$/.test(given) &&
        timingSafeEqual(Buffer.from(given, "hex"), want);
      if (!ok) {
        onUnverified?.({
          headerNames: Object.keys(headers).sort(),
          bodyBytes: Buffer.byteLength(rawBody, "utf8"),
        });
      }
      return ok;
    },

    parse(rawBody) {
      let v: unknown;
      try {
        v = JSON.parse(rawBody);
      } catch {
        return null;
      }
      if (!isRecord(v) || !isRecord(v["eventData"])) return null;
      const type = str(v["eventType"]);
      const data = v["eventData"];
      const reference = str(data["reference"]);
      const providerRef = str(data["transactionReference"]) ?? reference;
      if (type === null || !/_DISBURSEMENT$/.test(type) || reference === null) return null;
      if (providerRef === null || reference.length > 255) return null;
      const eventKey = `${type}:${providerRef}`;
      if (eventKey.length > 255) return null;
      return { eventKey, kind: "payout_update", reference, cardRef: null, amount: null };
    },
  };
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

  /** What a transfer's status field says; `text` is the raw reply, for the fee. */
  function fromStatus(body: unknown, text: string): PayoutResult {
    if (!isRecord(body)) return UNKNOWN;
    const status = str(body["status"]);
    const fee = feeFrom(text);
    const withFee = fee === null ? {} : { fee };
    if (status === "SUCCESS") {
      return { status: "succeeded", providerRef: str(body["transactionReference"]), ...withFee };
    }
    if (status === "REVERSED") {
      return { status: "reversed", providerRef: str(body["transactionReference"]), ...withFee };
    }
    if (status === "FAILED") {
      const why = str(body["transactionDescription"]) ?? str(body["comment"]) ?? status;
      return { status: "failed", retryable: false, reason: `Monnify ${status}: ${why}` };
    }
    return UNKNOWN; // PENDING, PENDING_AUTHORIZATION and anything new
  }

  return {
    id: config.id,
    webhooks: monnifyWebhooks(config.secretKey, config.onUnverifiedWebhook),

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
        return fromStatus(reply.envelope.responseBody, reply.text);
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
        return fromStatus(reply.envelope.responseBody, reply.text);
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
