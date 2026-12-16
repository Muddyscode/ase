import type { ReactNode } from "react";
import { PointerGlow } from "../_components/PointerGlow";
import { Reveal } from "../_components/Reveal";
import { Seal } from "../_components/Seal";
import "./site.css";

/**
 * The marketing site only. The preloader closes the seal once, on the first
 * visit (under 1.2 s); the dashboard has no preloader, so a person checking
 * their inbox never waits.
 */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="preloader" aria-hidden="true">
        <Seal closed={false} className="preloader-seal" />
      </div>
      <PointerGlow />
      <Reveal />
      {children}
    </>
  );
}
