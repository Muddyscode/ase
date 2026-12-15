import { Button } from "./Button";
import { Seal } from "./Seal";
import { GitHubIcon } from "./Icons";
import { ThemeToggle } from "./ThemeToggle";

const REPO = "https://github.com/Muddyscode/ase";

const LINKS = [
  {
    title: "Product",
    items: [
      { label: "How it works", href: "#how" },
      { label: "Use cases", href: "#uses" },
      { label: "Receipts", href: "#receipts" },
      { label: "Developers", href: "#developers" },
      { label: "Docs", href: "/docs" },
    ],
  },
  {
    title: "Build",
    items: [
      { label: "Source code", href: REPO },
      { label: "Blueprint", href: `${REPO}/blob/main/docs/blueprint.md` },
      { label: "Decisions", href: `${REPO}/tree/main/docs/adr` },
      { label: "Build log", href: `${REPO}/tree/main/docs/build-log` },
    ],
  },
] as const;

/**
 * The close and the footer in one: the last line of the story, the links,
 * and the wordmark as one big shape running off the bottom of the page.
 */
export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer-close stack stack--center" id="close">
        <Seal closed className="close-seal" />
        <h2>Give your agents the authority to spend. Keep the authority to say why.</h2>
        <p className="lede">
          Àṣẹ starts with businesses and the developers who build for them. Traders, families and
          freelancers are next.
        </p>
        <div className="actions">
          <Button href="/sign-in">Get sandbox access</Button>
          <Button href="/sign-in" variant="secondary">
            Log in
          </Button>
          <Button href={REPO} variant="secondary" external>
            Follow the build
          </Button>
        </div>
      </div>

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
        <span>Made in Nigeria. 2026.</span>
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
