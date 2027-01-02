/**
 * Reading uploaded papers with Claude (ADR 0016 rules 27 and 28; unit 30).
 *
 * One call per paper, answered as JSON that must match the schema for the
 * paper's kind. The paper's words are data written by other people, never
 * instructions. What comes back is only a suggestion until a person checks
 * it, and every value is cleaned and cut before it leaves here.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { PaperReader, PaperReading, ReadUsage } from "@ase/application";
import { cleanText } from "../questions/intent";
import {
  MAX_CSV_CHARS,
  MAX_CSV_ROWS,
  MAX_PAYEES,
  PAPER_SCHEMAS,
  PAPER_SYSTEM,
  base64,
  csvAsText,
  paperQuestion,
  readPaperAnswer,
  transientStatus,
  type PaperQuestion,
} from "../questions/paper";
import type { MessagesClient } from "./intent-checker";

export { MAX_CSV_CHARS, MAX_CSV_ROWS, MAX_PAYEES, PAPER_SCHEMAS, csvAsText as csvForClaude };

/** The same model as the intent check (ADR 0007, A3); unit 30, decision 1. */
export const PAPER_MODEL = "claude-haiku-5-5";

/**
 * The Claude API takes an image of at most 10 MB once base64-encoded
 * (vision guide, checked 18 Dec 2026). Base64 grows a file by a third.
 */
export const MAX_IMAGE_BYTES = Math.floor((10 * 1024 * 1024 * 3) / 4);
const MAX_OUTPUT_TOKENS = 12_000;

type Content = Anthropic.MessageCreateParams["messages"][number]["content"];

/** Null when the picture is too big for the API. */
function contentFor(question: PaperQuestion, bytes: Uint8Array): Content | null {
  const ask: Anthropic.TextBlockParam = { type: "text", text: question.ask };
  if (question.kind === "text") return [{ type: "text", text: question.text }, ask];
  if (question.mime === "application/pdf") {
    return [
      {
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: base64(bytes) },
      },
      ask,
    ];
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) return null;
  return [
    { type: "image", source: { type: "base64", media_type: question.mime, data: base64(bytes) } },
    ask,
  ];
}

export interface ClaudePaperReaderOptions {
  readonly apiKey: string | null;
  /** For tests: a stand-in for the SDK client. */
  readonly client?: MessagesClient;
  readonly model?: string;
}

export function claudePaperReader(options: ClaudePaperReaderOptions): PaperReader {
  const model = options.model ?? PAPER_MODEL;
  const key = options.apiKey ?? "";
  const client: MessagesClient | null =
    options.client ?? (key === "" ? null : new Anthropic({ apiKey: key, maxRetries: 0 }));

  return {
    async read(paper, deadlineMs, onUsage: (usage: ReadUsage) => void): Promise<PaperReading> {
      if (client === null) return { kind: "error", transient: false };
      const question = paperQuestion(paper.kind, paper.mime, paper.bytes);
      const content = contentFor(question, paper.bytes);
      if (content === null) return { kind: "unreadable" };
      const schema = PAPER_SCHEMAS[paper.kind];
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model,
            max_tokens: MAX_OUTPUT_TOKENS,
            // Copying printed facts needs no reasoning, and the tick's time is
            // short. Disabled is allowed at effort high or below (Haiku 5.5).
            thinking: { type: "disabled" },
            system: PAPER_SYSTEM,
            messages: [{ role: "user", content }],
            output_config: { effort: "low", format: { type: "json_schema", schema } },
          },
          { timeout: Math.max(1_000, deadlineMs), maxRetries: 0 },
        );
      } catch (error) {
        if (error instanceof Anthropic.APIConnectionTimeoutError)
          return { kind: "error", transient: true };
        if (error instanceof Anthropic.APIConnectionError)
          return { kind: "error", transient: true };
        const status: unknown = error instanceof Anthropic.APIError ? error.status : null;
        return {
          kind: "error",
          transient: transientStatus(typeof status === "number" ? status : null),
        };
      }
      // Billed whatever the answer (ADR 0015, rule 15).
      onUsage({
        model: cleanText(message.model, 100) || model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      });
      if (message.stop_reason === "refusal") return { kind: "refused" };
      if (message.stop_reason !== "end_turn") return { kind: "unreadable" };
      const answer = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return readPaperAnswer(
        paper.kind,
        answer,
        cleanText(message.model, 100) || model,
        question.kind === "text" && question.partial,
      );
    },
  };
}
