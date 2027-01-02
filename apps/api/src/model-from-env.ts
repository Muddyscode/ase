/**
 * Which model Àṣẹ asks, from the keys in the environment (ADR 0022).
 *
 * Claude whenever its key is there, otherwise Gemini, otherwise nobody: every
 * check then fails closed to a person, and papers stay unread. Only one is
 * ever asked. When it fails, a person decides; the question is never passed
 * on to the other one.
 */
import {
  claudeIntentChecker,
  claudePaperReader,
  geminiIntentChecker,
  geminiPaperReader,
} from "@ase/adapters";
import type { IntentChecker, PaperReader } from "@ase/application";

type Env = Readonly<Record<string, string | undefined>>;

export type ModelChoice =
  { readonly provider: "claude" | "gemini"; readonly apiKey: string } | { readonly provider: null };

export function modelFromEnv(env: Env): ModelChoice {
  const claude = env["ANTHROPIC_API_KEY"] ?? "";
  if (claude !== "") return { provider: "claude", apiKey: claude };
  const gemini = env["GEMINI_API_KEY"] ?? "";
  if (gemini !== "") return { provider: "gemini", apiKey: gemini };
  return { provider: null };
}

export function intentCheckerFromEnv(env: Env): IntentChecker {
  const choice = modelFromEnv(env);
  if (choice.provider === "gemini") return geminiIntentChecker({ apiKey: choice.apiKey });
  return claudeIntentChecker({ apiKey: choice.provider === null ? null : choice.apiKey });
}

/** Null without a key: papers wait, unread. */
export function paperReaderFromEnv(env: Env): PaperReader | null {
  const choice = modelFromEnv(env);
  if (choice.provider === null) return null;
  return choice.provider === "gemini"
    ? geminiPaperReader({ apiKey: choice.apiKey })
    : claudePaperReader({ apiKey: choice.apiKey });
}
