import Link from "next/link";
import { KeyIcon, WebhookIcon } from "../../_components/Icons";

const TABS = [
  { id: "overview", name: "Overview", href: "/app/developers", icon: null },
  { id: "keys", name: "Keys", href: "/app/developers/keys", icon: KeyIcon },
  { id: "webhooks", name: "Webhooks", href: "/app/developers/webhooks", icon: WebhookIcon },
] as const;

export type DevTab = (typeof TABS)[number]["id"];

/** The three developer screens, one row. The page you are on is marked. */
export function DevNav({ active, webhooks }: { active: DevTab; webhooks: boolean }) {
  return (
    <nav className="dv-nav" aria-label="Developers">
      {TABS.filter((t) => webhooks || t.id !== "webhooks").map((t) => {
        const Icon = t.icon;
        return (
          <Link
            key={t.id}
            href={t.href}
            className="dv-nav-link"
            aria-current={t.id === active ? "page" : undefined}
          >
            {Icon !== null && <Icon className="dv-nav-icon" />}
            {t.name}
          </Link>
        );
      })}
    </nav>
  );
}
