import { Button } from "./Button";
import { GitHubIcon } from "./Icons";
import { Seal } from "./Seal";
import { ThemeToggle } from "./ThemeToggle";

const REPO = "https://github.com/Muddyscode/ase";

const LINKS = [
  {
    title: "Product",
    items: [
      { label: "Product", href: "/product" },
      { label: "Developers", href: "/developers" },
      { label: "Pricing", href: "/pricing" },
      { label: "Security", href: "/security" },
      { label: "Docs", href: "/docs" },
    ],
  },
  {
    title: "Company",
    items: [
      { label: "About", href: "/about" },
      { label: "Contact", href: "/contact" },
      { label: "Source code", href: REPO },
    ],
  },
  {
    title: "Legal",
    items: [
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
    ],
  },
  {
    title: "Status",
    items: [{ label: "System status", href: "/status" }],
  },
] as const;

/**
 * The close and the footer in one: one heading and one button, the links, the
 * legal line, and the wordmark under an Indigo dusk glow rising from a corner.
 */
export function Footer({ close = true }: { close?: boolean }) {
  return (
    <footer className="footer">
      <div className="footer-dusk" aria-hidden="true" />
      {close && (
        <div className="wrap footer-close stack stack--center rise" id="close">
          <Seal closed className="close-seal" />
          <h2>Give it the authority. Go to bed.</h2>
          <div className="actions">
            <Button href="/sign-in">Get sandbox access</Button>
          </div>
        </div>
      )}

      <div className="wrap footer-grid">
        <p className="footer-meaning">
          Àṣẹ is Yoruba for authority: the power to make things happen, and &ldquo;so be it.&rdquo;
        </p>
        {LINKS.map((group) => (
          <nav className="footer-links" key={group.title} aria-label={group.title}>
            <p className="footer-title">{group.title}</p>
            <ul>
              {group.items.map((item) => {
                const external = item.href.startsWith("http");
                return (
                  <li key={item.label}>
                    <a
                      href={item.href}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    >
                      {item.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
        ))}
      </div>

      <div className="wrap footer-bottom">
        <span className="footer-legal">
          Àṣẹ is software, not a bank. Live payments will move through licensed partners. The
          sandbox moves no real money. Made in Nigeria, 2026.
        </span>
        <span className="footer-tools">
          <a
            className="icon-button"
            href={REPO}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Àṣẹ on GitHub"
          >
            <GitHubIcon />
          </a>
          <ThemeToggle />
        </span>
      </div>

      <div className="footer-mark" aria-hidden="true">
        à<span className="underdot">s</span>
        <span className="underdot">e</span>
      </div>
    </footer>
  );
}
