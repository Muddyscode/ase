import type { Metadata } from "next";
import { safeNext } from "../_lib/settings";
import { LinkForm } from "./LinkForm";

export const metadata: Metadata = { title: "Sign in" };

const PROBLEMS: Record<string, string> = {
  link: "That link has expired or was already used. Ask for a new one.",
  ended: "Your console session ended. Sign in again.",
};

/** Screen 32: step one of two. */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  const next = safeNext(typeof q["next"] === "string" ? q["next"] : null);
  const problem = typeof q["problem"] === "string" ? PROBLEMS[q["problem"]] : undefined;
  return (
    <div className="gate">
      <div className="card">
        {problem !== undefined && (
          <p className="note error" role="alert">
            {problem}
          </p>
        )}
        <LinkForm next={next} />
      </div>
    </div>
  );
}
