import { headers } from "next/headers";
import { siteOrigin } from "./settings";

/** This site's own origin for links in emails, or null if it can't be trusted. */
export async function requestOrigin(): Promise<string | null> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return siteOrigin(`${proto}://${host}`);
}
