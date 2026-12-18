"use server";

import { requestOrigin } from "../_lib/origin";
import { readConfig } from "../_lib/settings";
import { checkSignUp, cleanSource, metadataFor, type SignUpField } from "../_lib/sign-up";
import { supabaseServer } from "../_lib/supabase-server";

export interface SignUpState {
  readonly sent: boolean;
  readonly email: string;
  readonly error: string | null;
  readonly field: SignUpField | null;
}

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/**
 * Screen 13. Emails a one-time link, like sign-in, and keeps the answers on
 * the new account as hints. The link goes to /app, which sends a person with
 * no workspace to /access, where the sandbox request is already filled in. Signing up grants nothing: a person
 * reads every sandbox request (ADR 0015).
 */
export async function signUp(_prev: SignUpState, form: FormData): Promise<SignUpState> {
  const raw = {
    name: text(form, "name"),
    email: text(form, "email"),
    kind: text(form, "kind"),
    wants: text(form, "wants"),
  };
  const check = checkSignUp(raw);
  if (!check.ok) {
    return { sent: false, email: raw.email, error: check.error, field: check.field };
  }
  const { values } = check;
  const config = readConfig();
  const origin = await requestOrigin();
  if (config === null || origin === null) {
    return {
      sent: false,
      email: values.email,
      error: "Sign-up is not set up on this server yet.",
      field: null,
    };
  }
  const supabase = await supabaseServer(config);
  const { error } = await supabase.auth.signInWithOtp({
    email: values.email,
    options: {
      shouldCreateUser: true,
      // Supabase keeps this only when the account is new.
      data: metadataFor(values, cleanSource(text(form, "source"))),
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent("/app")}`,
    },
  });
  // The same answer whatever Supabase says, so this form can't be used to
  // find out who already has an account. Rate limits are the exception.
  if (error !== null && error.status === 429) {
    return {
      sent: false,
      email: values.email,
      error: "Too many links asked for. Wait a minute and try again.",
      field: null,
    };
  }
  return { sent: true, email: values.email, error: null, field: null };
}
