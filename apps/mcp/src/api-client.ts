/**
 * The REST API, as the agent's key sees it. The MCP server holds no
 * database connection and no secret but this key (ADR 0012, 2.1): every
 * rule the API enforces applies to MCP without a second copy.
 */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** e.g. http://localhost:3001 */
  readonly apiUrl: string;
  readonly agentKey: string;
  readonly fetch?: FetchLike;
  /** Per request. */
  readonly timeoutMs?: number;
}

export type ApiResult =
  | { readonly ok: true; readonly status: number; readonly body: unknown }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
      readonly details: unknown;
    };

export interface ApiClient {
  get(path: string): Promise<ApiResult>;
  post(path: string, body: unknown, idempotencyKey?: string): Promise<ApiResult>;
}

export function apiClient(options: ApiClientOptions): ApiClient {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const base = options.apiUrl.replace(/\/+$/, "");
  const call = async (path: string, init: RequestInit): Promise<ApiResult> => {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${options.agentKey}`,
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        status: 0,
        code: "unreachable",
        message: `Could not reach the Àṣẹ API at ${base} (${why}). Is it running?`,
        details: null,
      };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Not JSON: treated as an error below if the status says so.
    }
    if (res.ok) return { ok: true, status: res.status, body };
    const e = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)
      ?.error;
    return {
      ok: false,
      status: res.status,
      code: typeof e?.code === "string" ? e.code : `http_${res.status}`,
      message: typeof e?.message === "string" ? e.message : `The API answered ${res.status}.`,
      details: e?.details ?? null,
    };
  };

  return {
    get: (path) => call(path, { method: "GET" }),
    post: (path, body, idempotencyKey) =>
      call(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
        },
        body: JSON.stringify(body),
      }),
  };
}
