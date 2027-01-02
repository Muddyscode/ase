/** Stands in for Google in tests: records each request and answers what it is told. */
import { GEMINI_MODEL, type GeminiFetch } from "./generate";

export interface SeenRequest {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: Record<string, unknown>;
}

export function googleWith(handler: (init: RequestInit) => Promise<Response> | Response): {
  readonly fetch: GeminiFetch;
  readonly seen: SeenRequest[];
} {
  const seen: SeenRequest[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      const raw = init.body;
      const body = JSON.parse(typeof raw === "string" ? raw : "{}") as Record<string, unknown>;
      seen.push({ url, init, body });
      return handler(init);
    },
  };
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** A finished answer, shaped as Google's reference gives it. */
export const geminiReply = (
  answer: unknown,
  candidate: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
): Response =>
  json({
    candidates: [
      {
        content: {
          role: "model",
          parts: [{ text: typeof answer === "string" ? answer : JSON.stringify(answer) }],
        },
        finishReason: "STOP",
        index: 0,
        ...candidate,
      },
    ],
    usageMetadata: { promptTokenCount: 412, candidatesTokenCount: 31, totalTokenCount: 443 },
    modelVersion: GEMINI_MODEL,
    ...over,
  });
