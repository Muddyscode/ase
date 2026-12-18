import type { NextConfig } from "next";

/**
 * Sent with every page. The console changes every workspace, so no site may
 * frame it, and no search engine may list it (ADR 0016, rule 44: its own
 * address, never linked from anywhere).
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
  { key: "Cache-Control", value: "private, no-store" },
];

const nextConfig: NextConfig = {
  // Internal packages ship TypeScript source (ADR 0001, section 2.4), so Next compiles them.
  transpilePackages: ["@ase/ui", "@ase/contracts"],
  poweredByHeader: false,
  headers: () => Promise.resolve([{ source: "/:path*", headers: SECURITY_HEADERS }]),
};

export default nextConfig;
