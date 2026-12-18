import { describe, expect, it } from "vitest";
import { fetchWebhookSender } from "./fetch-sender";

describe("fetchWebhookSender", () => {
  it("posts the body and headers without following redirects", async () => {
    let seen: RequestInit | undefined;
    const sender = fetchWebhookSender((_url, init) => {
      seen = init;
      return Promise.resolve(new Response(null, { status: 302 }));
    });
    const out = await sender.post("https://a.example.com", { "ase-delivery": "d1" }, "{}");
    expect(out).toEqual({ kind: "answered", status: 302 });
    expect(seen?.redirect).toBe("manual");
    expect(seen?.method).toBe("POST");
    expect(seen?.body).toBe("{}");
  });

  it("treats an opaque redirect as a failure", async () => {
    const opaque = { status: 0, body: null } as unknown as Response;
    const sender = fetchWebhookSender(() => Promise.resolve(opaque));
    expect(await sender.post("https://a.example.com", {}, "{}")).toEqual({
      kind: "failed",
      error: "redirected",
    });
  });

  it("gives up after the timeout", async () => {
    const sender = fetchWebhookSender(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)),
        ),
      20,
    );
    expect(await sender.post("https://a.example.com", {}, "{}")).toEqual({
      kind: "failed",
      error: "timed out",
    });
  });

  it("never throws when it can't connect", async () => {
    const sender = fetchWebhookSender(() => Promise.reject(new TypeError("fetch failed")));
    expect(await sender.post("https://a.example.com", {}, "{}")).toEqual({
      kind: "failed",
      error: "could not connect",
    });
  });
});
