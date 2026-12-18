import type { ReactNode } from "react";
import { requireSession } from "../_lib/console-api";
import { Rail } from "./Rail";

/**
 * Every console screen. No session cookie means the code step is not done;
 * the API checks the session itself on each page's own calls.
 */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  await requireSession();
  return (
    <div className="shell">
      <Rail />
      <main>{children}</main>
    </div>
  );
}
