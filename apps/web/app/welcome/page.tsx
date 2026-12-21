import { redirect } from "next/navigation";
import { accountApi, workspaceApi } from "../_lib/member-api";
import { signUpHints } from "../_lib/sign-up-hints";
import "./welcome.css";
import { WelcomeFlow } from "./WelcomeFlow";

export const metadata = { title: "Welcome", robots: { index: false, follow: false } };

/**
 * Screen 19 (the welcome), then onboarding, screens 39 to 45. Only the owner of a workspace that is not
 * set up yet sees it; everyone else goes where they belong.
 */
export default async function WelcomePage() {
  const r = await accountApi.get();
  if (!r.ok) {
    if (r.status === 401) redirect("/sign-in?problem=session");
    redirect("/app");
  }
  const m = r.value.membership;
  if (m === null) redirect(r.value.operator ? "/app/admin" : "/access");
  if (m.role !== "owner") redirect("/app");
  const w = await workspaceApi.get(m.workspaceId);
  if (w.ok && w.value.onboardedAt !== null) redirect("/app");
  const hints = await signUpHints();
  const decided = r.value.request?.status === "approved" ? r.value.request.decidedAt : null;
  const arrival = {
    workspace: w.ok && w.value.name.trim() !== "" ? w.value.name : "Your workspace",
    approvedOn: decided === null ? null : onDay(decided),
  };
  return <WelcomeFlow suggested={hints.kind} arrival={arrival} />;
}

/** "18 December", in Lagos, worded on the server so the page reads the same everywhere. */
function onDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "Africa/Lagos",
  }).format(new Date(iso));
}
