import { redirect } from "next/navigation";
import { oauthApi } from "../../_lib/member-api";
import { consentPath, isRequestId } from "../../_lib/oauth-consent";
import "../../sign-in/signin.css";
import "./consent.css";
import { ConsentView } from "./ConsentView";

export const metadata = {
  title: "Connect an agent",
  robots: { index: false, follow: false },
};

/**
 * Screen 28: an app asks to connect an agent to a workspace (ADR 0019 (a)).
 * Reached from the API's /oauth/authorize. Everything shown comes from
 * GET /v1/oauth/requests/{id}; the API decides who may answer.
 */
export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params["request"];
  const requestId = typeof raw === "string" ? raw.toLowerCase() : null;
  if (!isRequestId(requestId)) return <ConsentView kind="gone" />;

  const r = await oauthApi.request(requestId);
  if (!r.ok) {
    if (r.status === 401) {
      redirect(`/sign-in?problem=session&next=${encodeURIComponent(consentPath(requestId))}`);
    }
    if (r.status === 404) return <ConsentView kind="gone" />;
    return <ConsentView kind="error" detail={r.message} />;
  }
  return <ConsentView kind="ask" request={r.value} />;
}
