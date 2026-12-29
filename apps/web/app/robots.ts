import type { MetadataRoute } from "next";
import { LAUNCHED, siteUrl } from "./_lib/launch";

/**
 * Crawlers may read the public pages. Until launch every page also says
 * noindex (layout.tsx), which only works if crawlers are let in to read it.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/app", "/welcome", "/access", "/invite", "/oauth"],
    },
    ...(LAUNCHED ? { sitemap: `${siteUrl()}/sitemap.xml` } : {}),
  };
}
