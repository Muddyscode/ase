import { redirect } from "next/navigation";
import type { ApiResult } from "../../_lib/member-api";

/** What to show when the API says no. A lost session goes back to sign-in. */
export function Problem({ result }: { result: Extract<ApiResult<unknown>, { ok: false }> }) {
  if (result.status === 401) redirect("/sign-in?problem=session");
  if (result.status === 403) redirect("/sign-in?problem=member");
  return (
    <div className="empty" role="alert">
      <p>{result.message}</p>
    </div>
  );
}
