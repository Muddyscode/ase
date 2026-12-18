import { describe, expect, it } from "vitest";
import { ERROR_CODES, memberRole, v1 } from "./index";

const ngn = (minor: string) => ({ minor, currency: "NGN" as const });
const uuid = "0b6a2f6e-5d1b-4f3e-9a51-6f7d2c3b4a10";

describe("v1 contracts", () => {
  it("knows the five roles, in the old enum too", () => {
    expect(v1.role.options).toEqual(["owner", "approver", "payer", "finance_viewer", "developer"]);
    expect(memberRole.options).toEqual(v1.role.options);
  });

  it("adds the three new error codes", () => {
    for (const code of ["key_limit_exceeded", "invitation_invalid", "fresh_sign_in_required"]) {
      expect(ERROR_CODES).toContain(code);
    }
  });

  it("gives an approver a limit, and nobody else", () => {
    expect(
      v1.patchMemberRequest.safeParse({ role: "approver", approvalLimit: ngn("100000") }).success,
    ).toBe(true);
    expect(v1.patchMemberRequest.safeParse({ role: "approver" }).success).toBe(false);
    expect(
      v1.patchMemberRequest.safeParse({ role: "payer", approvalLimit: ngn("100000") }).success,
    ).toBe(false);
    expect(v1.patchMemberRequest.safeParse({ role: "payer" }).success).toBe(true);
  });

  it("lowercases an invited email and rejects a bad one", () => {
    const ok = v1.createInvitationRequest.parse({ email: " Ada@Example.COM ", role: "developer" });
    expect(ok.email).toBe("ada@example.com");
    expect(v1.createInvitationRequest.safeParse({ email: "nope", role: "developer" }).success).toBe(
      false,
    );
  });

  it("accepts the three pause lengths only", () => {
    for (const length of v1.PAUSE_FOR)
      expect(v1.pauseRequest.safeParse({ for: length }).success).toBe(true);
    expect(v1.pauseRequest.safeParse({ for: "2h" }).success).toBe(false);
  });

  it("needs a reason to decline, not to approve", () => {
    expect(v1.approvalAnswerRequest.safeParse({ answer: "approve" }).success).toBe(true);
    // Rule 19: a decline needs no reason.
    expect(v1.approvalAnswerRequest.safeParse({ answer: "decline" }).success).toBe(true);
    expect(
      v1.approvalAnswerRequest.safeParse({ answer: "decline", reason: "Wrong account" }).success,
    ).toBe(true);
    expect(
      v1.approvalAnswerRequest.safeParse({ answer: "decline", reason: "two\nlines" }).success,
    ).toBe(false);
  });

  it("keeps a mandate's amounts in order and in one currency", () => {
    const good = {
      purpose: "Fuel for the generators",
      period: "month",
      budget: ngn("10000"),
      singleCap: ngn("1000"),
      approvalThreshold: { minor: "0", currency: "NGN" },
      maxRequestsPerHour: 60,
      allowNight: true,
    };
    expect(v1.putMandateRequest.safeParse(good).success).toBe(true);
    expect(v1.putMandateRequest.safeParse({ ...good, singleCap: ngn("20000") }).success).toBe(
      false,
    );
    expect(
      v1.putMandateRequest.safeParse({ ...good, budget: { minor: "10000", currency: "USD" } })
        .success,
    ).toBe(false);
    expect(v1.putMandateRequest.safeParse({ ...good, purpose: "  " }).success).toBe(false);
  });

  it("names both bank and account when a payee's bank changes", () => {
    expect(v1.patchPayeeRequest.safeParse({ name: "Ola Stores" }).success).toBe(true);
    expect(v1.patchPayeeRequest.safeParse({ bankCode: "058" }).success).toBe(false);
    expect(
      v1.patchPayeeRequest.safeParse({ bankCode: "058", accountNumber: "0123456789" }).success,
    ).toBe(true);
    expect(v1.patchPayeeRequest.safeParse({}).success).toBe(false);
  });

  it("takes uploads up to 10 MB in four types", () => {
    const doc = {
      kind: "invoice",
      fileName: "inv.pdf",
      mime: "application/pdf",
      sizeBytes: 1000,
      sha256: "a".repeat(64),
    };
    expect(v1.createDocumentRequest.safeParse(doc).success).toBe(true);
    expect(
      v1.createDocumentRequest.safeParse({ ...doc, sizeBytes: v1.MAX_UPLOAD_BYTES + 1 }).success,
    ).toBe(false);
    expect(v1.createDocumentRequest.safeParse({ ...doc, mime: "image/gif" }).success).toBe(false);
  });

  it("accepts a reading or takes the person's own version, not both", () => {
    expect(v1.reviewDocumentRequest.safeParse({ accept: true }).success).toBe(true);
    expect(v1.reviewDocumentRequest.safeParse({ accept: false }).success).toBe(true);
    expect(
      v1.reviewDocumentRequest.safeParse({ accept: false, corrected: { total: "90" } }).success,
    ).toBe(true);
    expect(
      v1.reviewDocumentRequest.safeParse({ accept: true, corrected: { total: "90" } }).success,
    ).toBe(false);
  });

  it("marks notices read by ids or all, not both", () => {
    expect(v1.markReadRequest.safeParse({ all: true }).success).toBe(true);
    expect(v1.markReadRequest.safeParse({ ids: [uuid] }).success).toBe(true);
    expect(v1.markReadRequest.safeParse({ ids: [uuid], all: true }).success).toBe(false);
    expect(v1.markReadRequest.safeParse({ ids: [] }).success).toBe(false);
  });

  it("checks a key request's scopes", () => {
    const req = { purpose: "Pays staff", environment: "sandbox", scopes: ["payments:create"] };
    expect(v1.keyRequestBody.safeParse(req).success).toBe(true);
    expect(v1.keyRequestBody.safeParse({ ...req, scopes: [] }).success).toBe(false);
    expect(
      v1.keyRequestBody.safeParse({ ...req, scopes: ["payments:create", "payments:create"] })
        .success,
    ).toBe(false);
    expect(v1.keyRequestBody.safeParse({ ...req, scopes: ["admin"] }).success).toBe(false);
    expect(v1.keyRequestBody.safeParse({ ...req, agentName: "Payroll bot" }).success).toBe(false);
  });

  it("checks a new key's agent and limits", () => {
    const body = { agentId: uuid };
    const parsed = v1.newKeyBody.parse(body);
    expect(parsed.limitPerPayment).toBeNull();
    expect(v1.newKeyBody.safeParse({ agentId: "bot" }).success).toBe(false);
    expect(
      v1.newKeyBody.safeParse({ ...body, limitPerPayment: ngn("500"), limitPerDay: ngn("100") })
        .success,
    ).toBe(false);
    expect(v1.newKeyBody.safeParse({ ...body, limitRequestsPerMinute: 601 }).success).toBe(false);
  });

  it("only sends webhooks to https", () => {
    const hook = { url: "https://example.com/hooks", events: ["intent.settled"] };
    expect(v1.createWebhookEndpointRequest.safeParse(hook).success).toBe(true);
    expect(
      v1.createWebhookEndpointRequest.safeParse({ ...hook, url: "http://example.com/hooks" })
        .success,
    ).toBe(false);
    expect(v1.createWebhookEndpointRequest.safeParse({ ...hook, events: [] }).success).toBe(false);
  });

  it("pages lists 50 at a time by default", () => {
    expect(v1.pageQuery.parse({})).toEqual({ limit: 50 });
    expect(v1.pageQuery.parse({ limit: "10", before: "123" })).toEqual({
      limit: 10,
      before: "123",
    });
    expect(v1.pageQuery.safeParse({ limit: "51" }).success).toBe(false);
  });

  it("lets a plan be free", () => {
    expect(
      v1.planResponse.safeParse({
        audience: "household",
        monthlyPrice: ngn("0"),
        perPaymentFee: ngn("5000"),
      }).success,
    ).toBe(true);
    expect(
      v1.planResponse.safeParse({
        audience: "household",
        monthlyPrice: ngn("01"),
        perPaymentFee: ngn("0"),
      }).success,
    ).toBe(false);
  });
});
