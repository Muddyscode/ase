import { describe, expect, it } from "vitest";
import { dnsAddressGuard, isPrivateAddress } from "./address-guard";

const resolving = (addresses: string[]) => dnsAddressGuard(() => Promise.resolve(addresses));

describe("isPrivateAddress", () => {
  it.each([
    "10.1.2.3",
    "127.0.0.1",
    "169.254.169.254",
    "172.20.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:10.0.0.1",
    "not an ip",
  ])("%s is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:1.1.1.1"])("%s is public", (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("dnsAddressGuard", () => {
  it("lets a public name through", async () => {
    expect(await resolving(["93.184.215.14"]).check("https://agent.example.com/hooks")).toBe("ok");
  });

  it("refuses http, bare IPs, user info and local names without looking them up", async () => {
    const guard = dnsAddressGuard(() => Promise.reject(new Error("should not resolve")));
    for (const url of [
      "http://agent.example.com",
      "https://93.184.215.14/hooks",
      "https://[2606:4700::1111]/hooks",
      "https://user:pass@agent.example.com",
      "https://localhost/hooks",
      "https://db.internal/hooks",
    ]) {
      expect(await guard.check(url)).toBe("not_public");
    }
  });

  it("refuses a name if any of its addresses is private", async () => {
    expect(await resolving(["93.184.215.14", "10.0.0.5"]).check("https://a.example.com")).toBe(
      "not_public",
    );
  });

  it("says when a name doesn't resolve", async () => {
    expect(await resolving([]).check("https://a.example.com")).toBe("unresolvable");
    const failing = dnsAddressGuard(() => Promise.reject(new Error("ENOTFOUND")));
    expect(await failing.check("https://a.example.com")).toBe("unresolvable");
    expect(await failing.check("not a url")).toBe("unresolvable");
  });
});
