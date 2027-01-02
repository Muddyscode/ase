/**
 * The intent check, asked of Gemini (ADR 0022). The same question, schema and
 * strict reading as Claude's, and it fails closed the same way: no key, a
 * network error, a timeout, a refusal or an answer that does not match the
 * schema all come back as a non-verdict, which the merge turns into review.
 */
import type { IntentChecker } from "@ase/application";
import { failedIntentCheck, type IntentCheck } from "@ase/domain";
import {
  INTENT_ANSWER_SCHEMA,
  INTENT_SYSTEM,
  cleanText,
  readIntentAnswer,
  renderQuestion,
  warnIntentFailure,
  type IntentCheckFailure,
} from "../questions/intent";
import { GEMINI_MODEL, askGemini, type GeminiFetch } from "./generate";

/** One verdict and one sentence, with room for the little thinking that can't be turned off. */
const MAX_OUTPUT_TOKENS = 1_000;

export interface GeminiIntentCheckerOptions {
  /** null or empty: every check is `error` (fails closed). */
  readonly apiKey: string | null;
  /** For tests: a stand-in for the network. */
  readonly fetch?: GeminiFetch;
  readonly model?: string;
  /** Told when a check fails; never given request content. Defaults to one line on stderr. */
  readonly onFailure?: (failure: IntentCheckFailure) => void;
}

export function geminiIntentChecker(options: GeminiIntentCheckerOptions): IntentChecker {
  const model = options.model ?? GEMINI_MODEL;
  const key = options.apiKey ?? "";
  const report = options.onFailure ?? warnIntentFailure;
  const fail = (
    kind: Exclude<IntentCheckFailure["kind"], "no_key">,
    status: number | null = null,
  ): IntentCheck => {
    report({ kind, status, model });
    return failedIntentCheck(kind, model);
  };

  return {
    async check(question, deadlineMs, onUsage): Promise<IntentCheck> {
      if (key === "") {
        report({ kind: "no_key", status: null, model });
        return failedIntentCheck("error", null);
      }
      const result = await askGemini(
        key,
        {
          model,
          system: INTENT_SYSTEM,
          parts: [{ text: renderQuestion(question) }],
          schema: INTENT_ANSWER_SCHEMA,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
        deadlineMs,
        options.fetch,
      );
      if (result.kind === "timeout") return fail("timeout");
      if (result.kind === "error") return fail("error", result.status);
      // Every answered call is counted, refusals included (ADR 0015, rule 15).
      if (result.usage !== null) {
        onUsage?.({ ...result.usage, model: cleanText(result.usage.model, 100) || model });
      }
      if (result.kind !== "answered") {
        return fail(result.kind === "refused" ? "refused" : "invalid");
      }
      const answer = readIntentAnswer(result.text, result.usage.model, model);
      return answer.result === "invalid" ? fail("invalid") : answer;
    },
  };
}
