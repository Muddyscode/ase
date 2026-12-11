import { Wordmark } from "../_components/Wordmark";
import { safeNext } from "../_lib/settings";
import { SignInForm } from "./SignInForm";

export const metadata = { title: "Sign in · àṣẹ" };

const PROBLEMS: Record<string, string> = {
  link: "That sign-in link has expired or was already used. Ask for a new one.",
  session: "Your session ended. Sign in again.",
  member: "This account is not part of a workspace yet. Ask your workspace owner to add you.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNext(typeof params["next"] === "string" ? params["next"] : null);
  const problemKey = typeof params["problem"] === "string" ? params["problem"] : "";
  const problem = PROBLEMS[problemKey] ?? null;

  return (
    <main className="signin">
      <div className="signin-card">
        <Wordmark className="signin-mark" />
        <h1>Sign in to approve</h1>
        <p className="muted">We email you a link. No password to remember.</p>
        {problem !== null && (
          <p className="form-error" role="alert">
            {problem}
          </p>
        )}
        <SignInForm next={next} />
      </div>
    </main>
  );
}
