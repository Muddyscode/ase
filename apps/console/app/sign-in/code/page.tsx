import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { personApi } from "../../_lib/console-api";
import { readConfig, safeNext } from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";
import { CodeForm, SetupForm } from "./CodeForm";

export const metadata: Metadata = { title: "Your code" };

/**
 * Screen 33: step two of two. Reached from the email link. A person who is
 * not an operator sees Not found here (rule 48), before any authenticator
 * is set up. The code is asked for every time a console session starts.
 */
export default async function CodePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  const next = safeNext(typeof q["next"] === "string" ? q["next"] : null);

  const me = await personApi.account();
  if (!me.ok && me.status === 401) redirect("/sign-in");
  if (!me.ok) {
    return (
      <div className="gate">
        <div className="card">
          <h1>Not now</h1>
          <p className="muted">{me.message}</p>
        </div>
      </div>
    );
  }
  if (!me.value.operator) notFound();

  const config = readConfig();
  if (config === null) redirect("/sign-in");
  const supabase = await supabaseServer(config);
  const { data } = await supabase.auth.mfa.listFactors();
  const factor = data?.totp[0] ?? null;

  return (
    <div className="gate">
      <div className="card">
        {factor === null ? (
          <SetupForm next={next} />
        ) : (
          <CodeForm factorId={factor.id} next={next} />
        )}
      </div>
    </div>
  );
}
