import type { NextConfig } from "next";

/**
 * Sent with every page. The dashboard approves payments in two taps, so no
 * other site may frame it (clickjacking: an invisible frame over a decoy
 * button). The landing page gets the same rules; it has nothing to lose.
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  // Internal packages ship TypeScript source (ADR 0001, section 2.4), so Next compiles them.
  transpilePackages: ["@ase/ui", "@ase/contracts"],
  poweredByHeader: false,
  headers: () => Promise.resolve([{ source: "/:path*", headers: SECURITY_HEADERS }]),
};

export default nextConfig;
