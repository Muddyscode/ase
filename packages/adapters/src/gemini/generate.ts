/**
 * One question to Gemini, over plain HTTP (ADR 0022). The only code in Àṣẹ
 * that calls Google. It never throws and never approves: anything that is not
 * a finished answer comes back as a named failure.
 *
 * generateContent is the older of Google's two calls. Google says it stays
 * fully supported, and unlike the newer Interactions API it keeps nothing by
 * default (migration guide, read 2 January 2027).
 */
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Google's fastest, lowest-cost general model. It is on the free plan, reads
 * PDFs and pictures, and barely thinks by default (docs read 2 January 2027).
 */
export const GEMINI_MODEL = "gemini-3.5-flash-lite";

export type GeminiFetch = (url: string, init: RequestInit) => Promise<Response>;

export type GeminiPart =
  | { readonly text: string }
  | { readonly inlineData: { readonly mimeType: string; readonly data: string } };

export interface GeminiRequest {
  readonly model: string;
  readonly system: string;
  readonly parts: readonly GeminiPart[];
  /** JSON Schema the answer must match. */
  readonly schema: object;
  /** Counts any thinking too, so leave room above the answer itself. */
  readonly maxOutputTokens: number;
}

export interface GeminiUsage {
  /** The model Google says answered. */
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export type GeminiResult =
  /** `answered`: finished. `refused`: declined. `unusable`: cut off or not readable. */
  | { readonly kind: "answered"; readonly text: string; readonly usage: GeminiUsage }
  | { readonly kind: "refused" | "unusable"; readonly usage: GeminiUsage | null }
  | { readonly kind: "timeout" }
  /** `status` is null when no HTTP answer came back. */
  | { readonly kind: "error"; readonly status: number | null };

/** Finish reasons that mean Gemini would not answer, as opposed to could not. */
const REFUSALS: ReadonlySet<unknown> = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "ESCALATION",
]);

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};
const firstOf = (value: unknown): unknown =>
  Array.isArray(value) ? (value as unknown[])[0] : null;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

export async function askGemini(
  apiKey: string,
  request: GeminiRequest,
  deadlineMs: number,
  fetcher: GeminiFetch = fetch,
): Promise<GeminiResult> {
  const signal = AbortSignal.timeout(deadlineMs);
  let body: Fields;
  try {
    const response = await fetcher(`${ENDPOINT}/${request.model}:generateContent`, {
      method: "POST",
      // In a header, never in the address, so the key stays out of any log of addresses.
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.system }] },
        contents: [{ role: "user", parts: request.parts }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: request.schema,
          maxOutputTokens: request.maxOutputTokens,
          // The least this model allows; it cannot be switched off.
          thinkingConfig: { thinkingLevel: "minimal" },
        },
      }),
      // A redirect would carry the key to another host.
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: "error", status: response.status };
    }
    const text = await response.text();
    try {
      body = fieldsOf(JSON.parse(text));
    } catch {
      return { kind: "unusable", usage: null };
    }
  } catch {
    return signal.aborted ? { kind: "timeout" } : { kind: "error", status: null };
  }
  return readReply(body, request.model);
}

function readReply(body: Fields, asked: string): GeminiResult {
  const meta = fieldsOf(body["usageMetadata"]);
  const answeredBy = body["modelVersion"];
  const usage: GeminiUsage = {
    model: typeof answeredBy === "string" && answeredBy !== "" ? answeredBy : asked,
    inputTokens: count(meta["promptTokenCount"]),
    // Thinking is billed as output.
    outputTokens: count(meta["candidatesTokenCount"]) + count(meta["thoughtsTokenCount"]),
  };
  if (fieldsOf(body["promptFeedback"])["blockReason"] !== undefined) {
    return { kind: "refused", usage };
  }
  const candidate = fieldsOf(firstOf(body["candidates"]));
  const finish = candidate["finishReason"];
  if (REFUSALS.has(finish)) return { kind: "refused", usage };
  if (finish !== "STOP") return { kind: "unusable", usage };
  const parts = fieldsOf(candidate["content"])["parts"];
  const text = (Array.isArray(parts) ? parts.map(fieldsOf) : [])
    .filter((p) => p["thought"] !== true)
    .map((p) => (typeof p["text"] === "string" ? p["text"] : ""))
    .join("");
  return { kind: "answered", text, usage };
}
