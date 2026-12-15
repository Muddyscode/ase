import { safeNext } from "../_lib/settings";
import { SignInView } from "./SignInView";
import "./signin.css";

export const metadata = { title: "Sign in · àṣẹ" };

const PROBLEMS: Record<string, string> = {
  link: "That sign-in link has expired or was already used. Ask for a new one.",
  session: "Your session ended. Sign in again.",
  member: "This account is not part of a workspace yet. Sign in, then ask for sandbox access.",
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

  return <SignInView next={next} problem={problem} />;
}
