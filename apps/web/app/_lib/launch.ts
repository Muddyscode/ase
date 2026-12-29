/**
 * Whether search engines may list the site. Off until Michael launches it:
 * the site isn't public until the business and developer parts work well.
 * Links still open and still show a preview when shared.
 */
export const LAUNCHED: boolean = false;

/** The site's own address, for the sitemap. Vercel sets it on every deployment. */
export function siteUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const host = env["VERCEL_PROJECT_PRODUCTION_URL"] ?? "";
  return host === "" ? "http://localhost:3000" : `https://${host}`;
}
