/**
 * Downloads a paper from the private documents bucket (unit 30). Uses a
 * Supabase secret key, which only the worker holds: people's own sign-ins
 * never reach this. Stops reading as soon as the file is bigger than the
 * size it was uploaded at, so a swapped file can't fill memory.
 *
 * Assumption (unit 30, decision 2): a new `sb_secret_...` key goes in the
 * `apikey` header and Supabase's gateway turns it into service access; a
 * legacy service_role key (a JWT) also goes as a bearer token.
 */
import type { FetchedFile, FileFetcher } from "@ase/application";

export const DOCUMENTS_BUCKET = "documents";

export interface SupabaseFileFetcherOptions {
  /** The project's address, e.g. https://abc.supabase.co. */
  readonly url: string;
  readonly secretKey: string;
  readonly fetcher?: typeof fetch;
}

const looksLikeJwt = (key: string): boolean => key.split(".").length === 3 && key.startsWith("eyJ");

export function supabaseFileFetcher(options: SupabaseFileFetcherOptions): FileFetcher {
  const base = options.url.replace(/\/+$/, "");
  const doFetch = options.fetcher ?? fetch;
  const headers: Record<string, string> = { apikey: options.secretKey };
  if (looksLikeJwt(options.secretKey)) headers["authorization"] = `Bearer ${options.secretKey}`;

  return {
    async fetch(path, maxBytes, deadlineMs): Promise<FetchedFile> {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const url = `${base}/storage/v1/object/${DOCUMENTS_BUCKET}/${encoded}`;
      let response: Response;
      try {
        response = await doFetch(url, {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1_000, deadlineMs)),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        return {
          kind: "error",
          message: name === "TimeoutError" ? "timed out" : "could not connect",
        };
      }
      if (response.status === 404 || response.status === 400) {
        // Storage answers 400 with "not found" in its body for a missing object.
        await response.body?.cancel();
        return { kind: "missing" };
      }
      if (!response.ok || response.body === null) {
        await response.body?.cancel();
        return { kind: "error", message: `storage answered ${response.status}` };
      }
      const declared = Number(response.headers.get("content-length") ?? "NaN");
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body.cancel();
        return { kind: "too_big" };
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      // Node's web streams can be read with for await; the DOM types don't say so.
      const body = response.body as unknown as AsyncIterable<Uint8Array>;
      try {
        for await (const value of body) {
          total += value.byteLength;
          if (total > maxBytes) return { kind: "too_big" };
          chunks.push(value);
        }
      } catch {
        return { kind: "error", message: "download cut off" };
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.byteLength;
      }
      return { kind: "file", bytes };
    },
  };
}
