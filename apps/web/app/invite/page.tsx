import { accountApi } from "../_lib/member-api";
import "../sign-in/signin.css";
import { InviteView } from "./InviteView";

export const metadata = {
  title: "Invitation",
  robots: { index: false, follow: false },
};

/**
 * Where an invitation link lands (rule 10). Open to anyone: someone signed
 * out is asked to sign in, and the page keeps the invitation in this
 * browser until they come back. Accepting needs a tap, never a page load.
 */
export default async function InvitePage() {
  const r = await accountApi.get();
  return <InviteView email={r.ok ? r.value.email : null} />;
}
