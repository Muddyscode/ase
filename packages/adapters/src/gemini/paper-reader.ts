/**
 * Reading uploaded papers with Gemini (ADR 0022). The same questions, schemas
 * and cleaning as Claude's. What comes back is only a suggestion until a
 * person checks it (ADR 0016, rule 27).
 *
 * On Google's free plan people at Google may read what is sent, so only made-up
 * papers belong here until the project is on a paid plan.
 */
import type { PaperReader, PaperReading } from "@ase/application";
import { cleanText } from "../questions/intent";
import {
  PAPER_SCHEMAS,
  PAPER_SYSTEM,
  base64,
  paperQuestion,
  readPaperAnswer,
  transientStatus,
} from "../questions/paper";
import { GEMINI_MODEL, askGemini, type GeminiFetch, type GeminiPart } from "./generate";

const MAX_OUTPUT_TOKENS = 12_000;

export interface GeminiPaperReaderOptions {
  readonly apiKey: string | null;
  /** For tests: a stand-in for the network. */
  readonly fetch?: GeminiFetch;
  readonly model?: string;
}

export function geminiPaperReader(options: GeminiPaperReaderOptions): PaperReader {
  const model = options.model ?? GEMINI_MODEL;
  const key = options.apiKey ?? "";

  return {
    async read(paper, deadlineMs, onUsage): Promise<PaperReading> {
      if (key === "") return { kind: "error", transient: false };
      const question = paperQuestion(paper.kind, paper.mime, paper.bytes);
      // Google takes 20 MB in one request (image guide, read 2 January 2027).
      // Uploads stop at 10 MB (migration 0024), about 14 MB once encoded.
      const shown: GeminiPart =
        question.kind === "text"
          ? { text: question.text }
          : { inlineData: { mimeType: question.mime, data: base64(paper.bytes) } };
      const result = await askGemini(
        key,
        {
          model,
          system: PAPER_SYSTEM,
          parts: [shown, { text: question.ask }],
          schema: PAPER_SCHEMAS[paper.kind],
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
        Math.max(1_000, deadlineMs),
        options.fetch,
      );
      if (result.kind === "timeout") return { kind: "error", transient: true };
      if (result.kind === "error") {
        return { kind: "error", transient: transientStatus(result.status) };
      }
      const answeredBy = cleanText(result.usage?.model ?? "", 100) || model;
      if (result.usage !== null) onUsage({ ...result.usage, model: answeredBy });
      if (result.kind !== "answered") {
        return { kind: result.kind === "refused" ? "refused" : "unreadable" };
      }
      return readPaperAnswer(
        paper.kind,
        result.text,
        answeredBy,
        question.kind === "text" && question.partial,
      );
    },
  };
}
