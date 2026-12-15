import type { ReactNode } from "react";
import { Seal } from "../_components/Seal";
import "./site.css";

/**
 * The marketing site only. The preloader closes the seal once per tab; the
 * dashboard has no preloader, so a person checking their inbox never waits.
 */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="preloader" aria-hidden="true">
        <Seal closed={false} className="preloader-seal" />
      </div>
      {children}
    </>
  );
}
