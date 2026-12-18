"use server";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { personApi, sessionsApi } from "../../_lib/console-api";
import {
  CONSOLE_COOKIE,
  CONSOLE_COOKIE_OPTIONS,
  readConfig,
  safeNext,
  totpCode,
} from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = "Àṣẹ console";

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

/**
 * Only an operator gets this far. Anyone else sees Not found (rule 48),
 * and no authenticator is ever added to their account.
 */
async function operatorOnly(): Promise<void> {
  const me = await personApi.account();
  if (!me.ok && me.status === 401) redirect("/sign-in");
  if (!me.ok) throw new Error(me.message);
  if (!me.value.operator) notFound();
}

export type SetupState =
  | { readonly kind: "idle"; readonly error: string | null }
  | {
      readonly kind: "scan";
      readonly factorId: string;
      readonly qr: string;
      readonly secret: string;
    };

/**
 * First visit: add an authenticator to the operator's account. Earlier
 * set-ups that were never finished are removed first, so the account keeps
 * at most one unfinished factor.
 */
export async function setUp(): Promise<SetupState> {
  await operatorOnly();
  const config = readConfig();
  if (config === null) return { kind: "idle", error: "The console is not configured." };
  const supabase = await supabaseServer(config);
  const listed = await supabase.auth.mfa.listFactors();
  if (listed.error !== null) return { kind: "idle", error: "Could not reach sign-in. Try again." };
  if (listed.data.totp.length > 0) redirect("/sign-in/code");
  for (const f of listed.data.all) {
    if (f.factor_type === "totp" && f.status === "unverified") {
      await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: NAME,
  });
  if (error !== null || !data.totp.qr_code.startsWith("data:image/svg+xml")) {
    return { kind: "idle", error: "Could not start the set-up. Try again." };
  }
  return { kind: "scan", factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

export interface CodeState {
  readonly error: string | null;
}

/**
 * Step two of two (rule 45): the six-digit code. A match lifts the
 * Supabase session to aal2; the API then opens a console session, whose id
 * lives in an httpOnly cookie for at most 8 hours (rule 46).
 */
export async function verify(_prev: CodeState, form: FormData): Promise<CodeState> {
  await operatorOnly();
  const factorId = text(form, "factorId");
  const code = totpCode(text(form, "code"));
  if (!UUID.test(factorId)) return { error: "Start again from the email link." };
  if (code === null) return { error: "Enter the six digits from your authenticator app." };

  const config = readConfig();
  if (config === null) return { error: "The console is not configured." };
  const supabase = await supabaseServer(config);
  const checked = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (checked.error !== null) {
    return checked.error.status === 429
      ? { error: "Too many tries. Wait a minute and try again." }
      : { error: "That code did not match. Codes change every 30 seconds." };
  }

  const started = await sessionsApi.start(checked.data.access_token);
  if (!started.ok) {
    if (started.status === 403) notFound();
    return { error: started.message };
  }
  const jar = await cookies();
  jar.set(CONSOLE_COOKIE, started.value.sessionId, CONSOLE_COOKIE_OPTIONS);
  redirect(safeNext(text(form, "next")));
}
