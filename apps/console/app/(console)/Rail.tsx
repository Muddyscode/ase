"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icons";

const LINKS = [
  { href: "/", label: "Overview", icon: Icon.overview },
  { href: "/requests", label: "Sandbox requests", icon: Icon.requests },
  { href: "/people", label: "People and sandboxes", icon: Icon.people },
  { href: "/claude", label: "Claude and limits", icon: Icon.claude },
  { href: "/keys", label: "API key requests", icon: Icon.keys },
  { href: "/workspaces", label: "Workspaces", icon: Icon.workspaces },
  { href: "/payments", label: "Payments", icon: Icon.payments },
  { href: "/plans", label: "Plans and fees", icon: Icon.plans },
  { href: "/activity", label: "Activity log", icon: Icon.activity },
] as const;

export function Rail() {
  const path = usePathname();
  return (
    <nav className="rail" aria-label="Console">
      <div className="brand">àṣẹ console</div>
      {LINKS.map(({ href, label, icon: I }) => {
        const here = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
        return (
          <Link key={href} href={href} aria-current={here ? "page" : undefined}>
            <I />
            {label}
          </Link>
        );
      })}
      <form action="/auth/sign-out" method="post">
        <button type="submit" className="quiet wide">
          <span className="inline">
            <Icon.signOut />
            Sign out
          </span>
        </button>
      </form>
    </nav>
  );
}
