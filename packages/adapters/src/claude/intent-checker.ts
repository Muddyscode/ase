/**
 * The intent check, asked of Claude (ADR 0007, 2.4). The only code in Àṣẹ
 * that imports the Anthropic SDK.
 *
 * Fails closed: no key, a network error, a timeout, a refusal or an answer
 * that does not match the schema all come back as a non-verdict, which the
 * merge turns into review. Nothing here can approve anything.
 */
import Anthropic from "@anthropic-ai/sdk";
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

export { cleanText, renderQuestion, type IntentCheckFailure };

/** Chosen in ADR 0007 (A3). One value, so it can change with data. */
export const INTENT_MODEL = "claude-haiku-5-5";

/** The part of the SDK client we use, so tests can stand in for it. */
export type MessagesClient = Pick<Anthropic, "messages">;

export interface ClaudeIntentCheckerOptions {
  /** null or empty: every check is `error` (fails closed, ADR 0007). */
  readonly apiKey: string | null;
  /** For tests: an SDK client built with a fake fetch. */
  readonly client?: MessagesClient;
  readonly model?: string;
  /**
   * Told when a check fails, so a bad key or an outage is visible instead of
   * silently sending everything to review. Never given request content.
   * Defaults to one JSON line on stderr.
   */
  readonly onFailure?: (failure: IntentCheckFailure) => void;
}

export function claudeIntentChecker(options: ClaudeIntentCheckerOptions): IntentChecker {
  const model = options.model ?? INTENT_MODEL;
  const key = options.apiKey ?? "";
  const report = options.onFailure ?? warnIntentFailure;
  const fail = (kind: IntentCheckFailure["kind"], status: number | null = null): IntentCheck => {
    report({ kind, status, model });
    return failedIntentCheck(kind === "no_key" ? "error" : kind, model);
  };
  const client: MessagesClient | null =
    options.client ?? (key === "" ? null : new Anthropic({ apiKey: key, maxRetries: 0 }));

  return {
    async check(question, deadlineMs, onUsage): Promise<IntentCheck> {
      if (client === null) {
        report({ kind: "no_key", status: null, model });
        return failedIntentCheck("error", null);
      }
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model,
            max_tokens: 300,
            // A one-word verdict and one sentence: thinking would spend the
            // 1.5 s. Disabled is allowed at effort high or below (Haiku 5.5).
            thinking: { type: "disabled" },
            system: INTENT_SYSTEM,
            messages: [{ role: "user", content: renderQuestion(question) }],
            output_config: { format: { type: "json_schema", schema: INTENT_ANSWER_SCHEMA } },
          },
          // The SDK retries twice by default; that would triple the wait.
          { timeout: deadlineMs, maxRetries: 0 },
        );
      } catch (error) {
        if (error instanceof Anthropic.APIConnectionTimeoutError) return fail("timeout");
        // APIError's status is typed loosely by the SDK; keep only a number.
        const status: unknown = error instanceof Anthropic.APIError ? error.status : null;
        return fail("error", typeof status === "number" ? status : null);
      }
      // Every answered call is billed, refusals included: report the tokens
      // before judging the answer (ADR 0015, rule 15).
      onUsage?.({
        model: cleanText(message.model, 100) || model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      });
      // No server-side fallback for Haiku 5.5: a refusal is review (ADR 0007, A6).
      if (message.stop_reason === "refusal") return fail("refused");
      if (message.stop_reason !== "end_turn") return fail("invalid");
      const text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      const answer = readIntentAnswer(text, message.model, model);
      return answer.result === "invalid" ? fail("invalid") : answer;
    },
  };
}
