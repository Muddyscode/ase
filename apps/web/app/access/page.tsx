import { redirect } from "next/navigation";
import { accountApi } from "../_lib/member-api";
import { signUpHints } from "../_lib/sign-up-hints";
import "../sign-in/signin.css";
import { AccessView, type AccessStage } from "./AccessView";

export const metadata = {
  title: "Sandbox access",
  robots: { index: false, follow: false },
};

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Where a signed-in person with no workspace lands (ADR 0015, rules 4 to 9).
 * Everything shown comes from GET /v1/account, which also counts them as
 * signed in for the console.
 */
export default async function AccessPage() {
  const r = await accountApi.get();
  if (!r.ok) {
    if (r.status === 401) redirect("/sign-in?problem=session");
    return <AccessView stage="error" email={null} detail={r.message} askedOn={null} />;
  }
  const a = r.value;
  if (a.membership !== null) redirect("/app");
  if (a.operator) redirect("/app/admin");

  const req = a.request;
  let stage: AccessStage = "form";
  let detail: string | null = null;
  if (req?.status === "pending") stage = "waiting";
  else if (req?.status === "approved") stage = "ended";
  else if (req?.status === "rejected" && a.askAgainAt !== null) {
    stage = "rejected";
    detail = day(a.askAgainAt);
  }

  // What they said when they signed up, if they did: the form starts filled in.
  const hints = stage === "form" ? await signUpHints() : null;

  return (
    <AccessView
      stage={stage}
      name={hints?.name ?? ""}
      building={hints?.wants ?? ""}
      email={a.email}
      detail={detail}
      askedOn={req === null ? null : day(req.createdAt)}
    />
  );
}
