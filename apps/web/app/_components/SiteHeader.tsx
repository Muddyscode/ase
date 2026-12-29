import { ThemeToggle } from "./ThemeToggle";
import { Wordmark } from "./Wordmark";

export const SITE_NAV = [
  { label: "Product", href: "/product" },
  { label: "Developers", href: "/developers" },
  { label: "Pricing", href: "/pricing" },
  { label: "Security", href: "/security" },
] as const;

/**
 * One header for every site page: four real pages, one quiet Log in link
 * (to /app, which sends a signed-out visitor to sign in), and one button.
 */
export function SiteHeader({ current }: { current?: string }) {
  return (
    <header className="nav-bar">
      <div className="wrap nav">
        <a href="/" className="nav-home" aria-label="àṣẹ, home">
          <Wordmark />
        </a>
        <nav className="nav-links" aria-label="Pages">
          {SITE_NAV.map((n) => (
            <a
              key={n.href}
              href={n.href}
              {...(current === n.href ? { "aria-current": "page" } : {})}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="nav-end">
          <ThemeToggle />
          <a href="/app" className="nav-login">
            Log in
          </a>
          <a href="/sign-up" className="button button--primary button--small nav-cta">
            <span className="button-label">
              <span>
                Get <span className="nav-cta-long">sandbox </span>access
              </span>
              <span aria-hidden="true">
                Get <span className="nav-cta-long">sandbox </span>access
              </span>
            </span>
          </a>
        </div>
      </div>
    </header>
  );
}
