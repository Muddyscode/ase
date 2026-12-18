import { describe, expect, it } from "vitest";
import { nodeBytesHasher } from "../crypto/node-bytes-hasher";
import { supabaseFileFetcher } from "./supabase-file-fetcher";

const WS = "00000000-0000-4000-8000-000000000001";

function fetcherWith(
  answer: (url: string, init: RequestInit) => Response | Promise<Response>,
  key = "sb_secret_abc",
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    calls.push({ url: href, init: init ?? {} });
    return answer(href, init ?? {});
  }) as typeof fetch;
  return {
    files: supabaseFileFetcher({ url: "https://abc.supabase.co/", secretKey: key, fetcher: fake }),
    calls,
  };
}

describe("supabaseFileFetcher", () => {
  it("downloads from the documents bucket with the secret key", async () => {
    const { files, calls } = fetcherWith(() => new Response(new Uint8Array([1, 2, 3])));
    expect(await files.fetch(`${WS}/doc 1`, 10, 5_000)).toEqual({
      kind: "file",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(calls[0]!.url).toBe(`https://abc.supabase.co/storage/v1/object/documents/${WS}/doc%201`);
    expect(calls[0]!.init.headers).toEqual({ apikey: "sb_secret_abc" });
  });

  it("also sends a legacy service key as a bearer token", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig";
    const { files, calls } = fetcherWith(() => new Response("x"), jwt);
    await files.fetch(`${WS}/d`, 10, 5_000);
    expect(calls[0]!.init.headers).toEqual({ apikey: jwt, authorization: `Bearer ${jwt}` });
  });

  it("stops at a file bigger than it was uploaded", async () => {
    const declared = fetcherWith(
      () => new Response("abcdef", { headers: { "content-length": "6" } }),
    );
    expect(await declared.files.fetch(`${WS}/d`, 5, 5_000)).toEqual({ kind: "too_big" });
    const streamed = fetcherWith(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(4));
              c.enqueue(new Uint8Array(4));
              c.close();
            },
          }),
        ),
    );
    expect(await streamed.files.fetch(`${WS}/d`, 5, 5_000)).toEqual({ kind: "too_big" });
  });

  it("tells a missing file from a storage problem", async () => {
    expect(
      await fetcherWith(() => new Response("", { status: 404 })).files.fetch("a", 5, 5_000),
    ).toEqual({ kind: "missing" });
    expect(
      await fetcherWith(() => new Response("", { status: 503 })).files.fetch("a", 5, 5_000),
    ).toEqual({
      kind: "error",
      message: "storage answered 503",
    });
    expect(
      await fetcherWith(() => Promise.reject(new TypeError("fetch failed"))).files.fetch(
        "a",
        5,
        5_000,
      ),
    ).toEqual({ kind: "error", message: "could not connect" });
  });

  it("hashes bytes as hex SHA-256", async () => {
    expect(await nodeBytesHasher.sha256(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
