/**
 * Keeps webhooks off private networks (unit 29). An address must be https,
 * name a host rather than a bare IP, carry no user or password, and every
 * address the name resolves to must be public. Checked when the address is
 * added and again before every send, since a name can be pointed elsewhere
 * later.
 *
 * Known gap (surfaced in unit 29): fetch looks the name up again, so a name
 * that changes between the check and the send (DNS rebinding) can still
 * slip through. Closing it needs pinning the checked address in the HTTP
 * client.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { AddressCheck, AddressGuard } from "@ase/application";

const v4 = (ip: string): number[] => ip.split(".").map(Number);

function privateV4(ip: string): boolean {
  const [a = 0, b = 0] = v4(ip);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // shared address space
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast and reserved
  );
}

function privateV6(ip: string): boolean {
  const lower = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped !== null) return privateV4(mapped[1] as string);
  return (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") || // unique local
    /^fe[89ab]/.test(lower) || // link-local
    lower.startsWith("ff") || // multicast
    lower.startsWith("64:ff9b:") || // NAT64
    lower.startsWith("2001:db8:")
  );
}

export const isPrivateAddress = (ip: string): boolean =>
  isIP(ip) === 4 ? privateV4(ip) : isIP(ip) === 6 ? privateV6(ip) : true;

export type Resolver = (host: string) => Promise<readonly string[]>;

const dnsResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export function dnsAddressGuard(resolve: Resolver = dnsResolver): AddressGuard {
  return {
    async check(raw): Promise<AddressCheck> {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return "unresolvable";
      }
      if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
        return "not_public";
      }
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) !== 0) return "not_public";
      if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
        return "not_public";
      }
      let addresses: readonly string[];
      try {
        addresses = await resolve(host);
      } catch {
        return "unresolvable";
      }
      if (addresses.length === 0) return "unresolvable";
      return addresses.some(isPrivateAddress) ? "not_public" : "ok";
    },
  };
}
