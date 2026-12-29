import type { MetadataRoute } from "next";
import { siteUrl } from "./_lib/launch";

/** Every public page. The e2e test opens each one, so a removed page fails there. */
const PAGES = [
  "/",
  "/product",
  "/developers",
  "/docs",
  "/pricing",
  "/security",
  "/about",
  "/contact",
  "/terms",
  "/privacy",
  "/status",
];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((path) => ({ url: `${siteUrl()}${path}` }));
}
