import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Internal packages ship TypeScript source (ADR 0001, section 2.4), so Next compiles them.
  transpilePackages: ["@ase/ui", "@ase/contracts"],
  images: {
    // Smallest files first; the browser takes the first one it supports.
    formats: ["image/avif", "image/webp"],
  },
};

export default nextConfig;
