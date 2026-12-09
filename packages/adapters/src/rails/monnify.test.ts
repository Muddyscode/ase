/**
 * The Monnify adapter against a fake fetch that answers as the sandbox did
 * on 2026-12-08. The live test at the end runs only with real sandbox keys
 * in the environment (never in CI).
 */
import { createHmac } from "node:crypto";
import { Money, type ProviderId } from "@ase/domain";
import { describe, expect, it } from "vitest";
import { monnifyTransfers, monnifyWebhooks, plainDecimal } from "./monnify";
import type { PayoutRequest } from "@ase/application";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: string | null;
  readonly auth: string;
}

type Route = (seen: Seen) => { status: number; body: unknown } | "throw";

function fakeFetch(route: Route) {
  const seen: Seen[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- a fetch stand-in must return a promise
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const s: Seen = {
      method: init?.method ?? "GET",
      url: input.toString(),
      body: typeof init?.body === "string" ? init.body : null,
      auth: headers["Authorization"] ?? "",
    };
    seen.push(s);
    if (s.url.endsWith("/api/v1/auth/login")) {
      return new Response(
        JSON.stringify({
          requestSuccessful: true,
          responseCode: "0",
          responseBody: { accessToken: `tok${seen.length}`, expiresIn: 3599 },
        }),
        { status: 200 },
      );
    }
    const r = route(s);
    if (r === "throw") throw new DOMException("The operation timed out.", "TimeoutError");
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status });
  }) as typeof fetch;
  return { fn, seen };
}

const ok = (responseBody: unknown) => ({
  status: 200,
  body: { requestSuccessful: true, responseMessage: "success", responseCode: "0", responseBody },
});
const refused = (status: number, code: string, message: string) => ({
  status,
  body: { requestSuccessful: false, responseMessage: message, responseCode: code },
});

function adapter(route: Route, now = () => 1_000_000) {
  const f = fakeFetch(route);
  const a = monnifyTransfers({
    id: "monnify" as ProviderId,
    baseUrl: "https://sandbox.monnify.com/",
    apiKey: "MK_TEST_X",
    secretKey: "SECRET",
    walletAccountNumber: "2592594893",
    fetch: f.fn,
    now,
  });
  return { a, seen: f.seen };
}

const req: PayoutRequest = {
  reference: "intent-1:1",
  amount: Money.of(1_234_567n, "NGN"),
  narration: "Pay rider <script> week 49",
  target: {
    kind: "bank_account",
    bankCode: "058",
    accountNumber: "0123456789",
    accountName: "EMEKA OKONKWO",
  },
};

const pending = {
  amount: 100,
  reference: "intent-1:1",
  status: "PENDING_AUTHORIZATION",
  comment: "Pending OTP authorization",
};

describe("sendTransfer", () => {
  it("sends the exact amount in naira, the account name, and our reference", async () => {
    const { a, seen } = adapter(() => ok(pending));
    await a.sendTransfer(req, "intent-1:1", 5_000);
    const send = seen.find((s) => s.url.endsWith("/api/v2/disbursements/single"));
    expect(send?.method).toBe("POST");
    expect(send?.body).toContain('"amount":12345.67,');
    const body = JSON.parse(send?.body ?? "{}") as Record<string, unknown>;
    expect(body).toMatchObject({
      reference: "intent-1:1",
      destinationBankCode: "058",
      destinationAccountNumber: "0123456789",
      destinationAccountName: "EMEKA OKONKWO",
      currency: "NGN",
      sourceAccountNumber: "2592594893",
      narration: "Pay rider script week 49",
    });
    expect(send?.auth).toBe("Bearer tok1");
  });

  it("logs in with the keys as Basic auth, once, and reuses the token", async () => {
    const { a, seen } = adapter(() => ok(pending));
    await a.sendTransfer(req, "k", 5_000);
    await a.getTransfer("intent-1:1", 5_000);
    const logins = seen.filter((s) => s.url.endsWith("/auth/login"));
    expect(logins).toHaveLength(1);
    expect(logins[0]?.auth).toBe(`Basic ${Buffer.from("MK_TEST_X:SECRET").toString("base64")}`);
  });

  it("renews a rejected token once", async () => {
    let calls = 0;
    const { a, seen } = adapter(() => {
      calls += 1;
      return calls === 1 ? { status: 401, body: {} } : ok({ ...pending, status: "SUCCESS" });
    });
    const r = await a.sendTransfer(req, "k", 5_000);
    expect(r.status).toBe("succeeded");
    expect(seen.filter((s) => s.url.endsWith("/auth/login"))).toHaveLength(2);
  });

  it("reads SUCCESS as success, REVERSED as reversed and only FAILED as failure", async () => {
    const answer = async (status: string) =>
      (
        await adapter(() =>
          ok({ ...pending, status, transactionReference: "MFDS1", transactionDescription: "x" }),
        ).a.sendTransfer(req, "k", 5_000)
      ).status;
    expect(await answer("SUCCESS")).toBe("succeeded");
    expect(await answer("FAILED")).toBe("failed");
    expect(await answer("REVERSED")).toBe("reversed");
    for (const s of ["PENDING", "PENDING_AUTHORIZATION", "IN_PROGRESS", "SOMETHING_NEW"]) {
      expect(await answer(s)).toBe("unknown");
    }
  });

  it("reads the fee as exact naira, and leaves out one it cannot read", async () => {
    const fee = async (raw: string) => {
      const r = await adapter(() => ({
        status: 200,
        body: `{"requestSuccessful":true,"responseCode":"0","responseBody":{"status":"SUCCESS","transactionReference":"MFDS1","fee":${raw}}}`,
      })).a.getTransfer("ref", 5_000);
      return r.status === "succeeded" ? r.fee : "not succeeded";
    };
    expect(await fee("35.0")).toEqual(Money.of(3_500n, "NGN"));
    expect(await fee("10.75")).toEqual(Money.of(1_075n, "NGN"));
    expect(await fee("-1")).toBeUndefined();
    expect(await fee('"x"')).toBeUndefined();
  });

  it("treats 'reference already exists' as unknown, never as failed", async () => {
    const { a } = adapter(() => refused(422, "D05", "Supplied reference already exists!"));
    expect(await a.sendTransfer(req, "k", 5_000)).toEqual({ status: "unknown" });
  });

  it("a validation refusal is a certain failure", async () => {
    const { a } = adapter(() => refused(422, "D01", "destination account name is required"));
    expect(await a.sendTransfer(req, "k", 5_000)).toEqual({
      status: "failed",
      retryable: false,
      reason: "Monnify refused: D01 destination account name is required",
    });
  });

  it("a timeout, a server error, rate limiting or a garbled body is unknown", async () => {
    for (const route of [
      () => "throw" as const,
      () => ({ status: 502, body: "<html>Bad gateway</html>" }),
      () => ({ status: 429, body: {} }),
      () => ({ status: 200, body: "not json" }),
    ]) {
      expect(await adapter(route).a.sendTransfer(req, "k", 5_000)).toEqual({ status: "unknown" });
    }
  });

  it("refuses anything but naira to a bank account, before calling", async () => {
    const { a, seen } = adapter(() => ok(pending));
    const usd = { ...req, amount: Money.of(100n, "USD") };
    expect((await a.sendTransfer(usd, "k", 5_000)).status).toBe("failed");
    expect(seen).toHaveLength(0);
  });
});

describe("getTransfer", () => {
  it("asks by our reference and maps the status", async () => {
    const { a, seen } = adapter(() =>
      ok({ ...pending, status: "SUCCESS", transactionReference: "MFDS9" }),
    );
    expect(await a.getTransfer("intent-1:1", 5_000)).toEqual({
      status: "succeeded",
      providerRef: "MFDS9",
    });
    expect(seen.at(-1)?.url).toBe(
      "https://sandbox.monnify.com/api/v2/disbursements/single/summary?reference=intent-1%3A1",
    );
  });

  it("D02 'not found' is reported as failed; the use case decides when to believe it", async () => {
    const { a } = adapter(() => refused(404, "D02", "Could not find disbursement transaction"));
    expect((await a.getTransfer("x", 5_000)).status).toBe("failed");
  });

  it("any other refusal or a timeout stays unknown", async () => {
    expect(await adapter(() => refused(404, "99", "?")).a.getTransfer("x", 5_000)).toEqual({
      status: "unknown",
    });
    expect(await adapter(() => "throw").a.getTransfer("x", 5_000)).toEqual({ status: "unknown" });
  });
});

describe("resolveAccount and getHealth", () => {
  it("returns the account name, or null for an account Monnify cannot find", async () => {
    expect(
      await adapter(() => ok({ accountName: "EMEKA OKONKWO" })).a.resolveAccount(
        "058",
        "0123456789",
      ),
    ).toEqual({ accountName: "EMEKA OKONKWO" });
    expect(
      await adapter(() => refused(404, "99", "Invalid account details supplied")).a.resolveAccount(
        "058",
        "0000000000",
      ),
    ).toBeNull();
  });

  it("reads the wallet balance exactly, even in scientific notation", async () => {
    const raw =
      '{"requestSuccessful":true,"responseCode":"0","responseBody":{"availableBalance":5.0E+9,"ledgerBalance":5.0E+9}}';
    const { a } = adapter(() => ({ status: 200, body: raw }));
    expect(await a.getHealth()).toEqual({ headroomMinor: 500_000_000_000n });
  });

  it("an unreadable balance is null, not zero", async () => {
    expect(await adapter(() => "throw").a.getHealth()).toEqual({ headroomMinor: null });
  });
});

describe("plainDecimal", () => {
  it.each([
    ["5.0E+9", "5000000000"],
    ["100.00", "100"],
    ["12345.67", "12345.67"],
    ["1.5e-2", "0.015"],
    ["35", "35"],
  ])("%s -> %s", (input, out) => {
    expect(plainDecimal(input)).toBe(out);
  });

  it("rejects text that is not a number", () => {
    expect(plainDecimal("NaN")).toBeNull();
    expect(plainDecimal("1e999")).toBeNull();
  });
});

const live =
  process.env["MONNIFY_API_KEY"] !== undefined && process.env["MONNIFY_SECRET_KEY"] !== undefined;

describe.skipIf(!live)("live Monnify sandbox (local only, needs .env keys)", () => {
  const a = monnifyTransfers({
    id: "monnify" as ProviderId,
    baseUrl: process.env["MONNIFY_BASE_URL"] ?? "https://sandbox.monnify.com",
    apiKey: process.env["MONNIFY_API_KEY"] ?? "",
    secretKey: process.env["MONNIFY_SECRET_KEY"] ?? "",
    walletAccountNumber: process.env["MONNIFY_WALLET_ACCOUNT_NUMBER"] ?? "",
  });

  it("sends once, refuses the same reference, and reads not-found", async () => {
    const reference = `ase-test-${Date.now()}`;
    const one = { ...req, reference, amount: Money.of(10_000n, "NGN") };
    const first = await a.sendTransfer(one, reference, 15_000);
    // With two-factor on, it waits for an OTP; without it, it may settle.
    expect(["unknown", "succeeded"]).toContain(first.status);
    expect(await a.sendTransfer(one, reference, 15_000)).toEqual({ status: "unknown" });
    expect(["unknown", "succeeded"]).toContain((await a.getTransfer(reference, 15_000)).status);
    expect((await a.getTransfer(`${reference}-never-sent`, 15_000)).status).toBe("failed");
    expect((await a.getHealth()).headroomMinor).not.toBeNull();
  }, 60_000);
});

describe("Monnify webhooks (shape not yet verified live)", () => {
  const secret = "sk_test";
  const sign = (body: string) => createHmac("sha512", secret).update(body).digest("hex");
  const body = JSON.stringify({
    eventType: "SUCCESSFUL_DISBURSEMENT",
    eventData: { reference: "intent:1", transactionReference: "MFDS1", status: "SUCCESS" },
  });

  it("accepts a body signed with the secret key, and nothing else", () => {
    const rejected: unknown[] = [];
    const r = monnifyWebhooks(secret, (info) => rejected.push(info));
    expect(r.verify(body, { "monnify-signature": sign(body) })).toBe(true);
    expect(r.verify(body, { "monnify-signature": sign(body).toUpperCase() })).toBe(true);
    expect(r.verify(`${body} `, { "monnify-signature": sign(body) })).toBe(false);
    expect(r.verify(body, { "monnify-signature": "00" })).toBe(false);
    expect(r.verify(body, {})).toBe(false);
    // Rejections report header names and size only, never values.
    expect(rejected[1]).toEqual({ headerNames: ["monnify-signature"], bodyBytes: body.length });
    expect(JSON.stringify(rejected)).not.toContain(sign(body));
  });

  it("reads a disbursement event as a hint with a stable key", () => {
    const r = monnifyWebhooks(secret);
    expect(r.parse(body)).toEqual({
      eventKey: "SUCCESSFUL_DISBURSEMENT:MFDS1",
      kind: "payout_update",
      reference: "intent:1",
      cardRef: null,
      amount: null,
    });
    expect(r.parse("not json")).toBeNull();
    expect(
      r.parse(JSON.stringify({ eventType: "SUCCESSFUL_TRANSACTION", eventData: {} })),
    ).toBeNull();
  });
});
