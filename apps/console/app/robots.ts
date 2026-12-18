import type { MetadataRoute } from "next";

/** Rule 44: the console is never listed. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
