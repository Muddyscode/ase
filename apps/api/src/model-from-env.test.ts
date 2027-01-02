/** Which model the keys choose (ADR 0022). No network: the choice alone. */
import { Money } from "@ase/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { intentCheckerFromEnv, modelFromEnv, paperReaderFromEnv } from "./model-from-env.js";

const question = {
  purpose: "Keep our infrastructure paid",
  rail: "card",
  amount: Money.of(2_000n, "USD"),
  merchant: "vercel.com",
  payee: null,
  task: "Renew the Vercel Pro plan",
  reason: "It renews today",
} as const;
const paper = {
  kind: "receipt",
  mime: "application/pdf",
  bytes: new Uint8Array([37, 80, 68, 70]),
} as const;

/** Every address asked, with the network answering 503. */
function offline(): string[] {
  const asked: string[] = [];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    asked.push(new URL(input instanceof Request ? input.url : input).host);
    return Promise.resolve(new Response("{}", { status: 503 }));
  });
  return asked;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("modelFromEnv", () => {
  it.each([
    [{ GEMINI_API_KEY: "g" }, { provider: "gemini", apiKey: "g" }],
    [
      { ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "g" },
      { provider: "gemini", apiKey: "g" },
    ],
    [{ ANTHROPIC_API_KEY: "a" }, { provider: "claude", apiKey: "a" }],
    [
      { ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" },
      { provider: "claude", apiKey: "a" },
    ],
    [{}, { provider: null }],
    [{ ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "" }, { provider: null }],
  ])("%o chooses %o", (env, choice) => {
    expect(modelFromEnv(env)).toEqual(choice);
  });

  it("asks Google alone with only Gemini's key, and a failure goes no further", async () => {
    const asked = offline();
    const env = { GEMINI_API_KEY: "g" };
    expect((await intentCheckerFromEnv(env).check(question, 1_500)).result).toBe("error");
    expect(await paperReaderFromEnv(env)?.read(paper, 1_500, () => undefined)).toEqual({
      kind: "error",
      transient: true,
    });
    expect(asked).toEqual([
      "generativelanguage.googleapis.com",
      "generativelanguage.googleapis.com",
    ]);
  });

  it("asks Claude alone when both keys are there, and a failure goes no further", async () => {
    const asked = offline();
    const env = { ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" };
    expect((await intentCheckerFromEnv(env).check(question, 1_500)).result).toBe("error");
    expect(await paperReaderFromEnv(env)?.read(paper, 1_500, () => undefined)).toEqual({
      kind: "error",
      transient: true,
    });
    expect(asked).toEqual(["api.anthropic.com", "api.anthropic.com"]);
  });

  it("with no key asks nobody: checks are errors and papers stay unread", async () => {
    const asked = offline();
    expect((await intentCheckerFromEnv({}).check(question, 1_500)).result).toBe("error");
    expect(paperReaderFromEnv({})).toBeNull();
    expect(asked).toEqual([]);
  });
});
