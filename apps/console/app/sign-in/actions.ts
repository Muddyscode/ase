"use server";

import { headers } from "next/headers";
import { EMAIL, consoleOrigin, readConfig, safeNext } from "../_lib/settings";
import { supabaseServer } from "../_lib/supabase-server";

export interface LinkState {
  readonly sent: boolean;
  readonly email: string;
  readonly error: string | null;
}

const text = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

/**
 * Step one of two (rule 45): an email link. Only people who already have
 * an Àṣẹ account get one (shouldCreateUser is off), and the answer is the
 * same for any address, so this form cannot tell anyone who is an operator
 * or who uses Àṣẹ. Rate limits are the one exception: the person must know
 * to wait. Being sent a link grants nothing; the API checks the operator
 * table and the authenticator code on every request.
 */
export async function sendLink(_prev: LinkState, form: FormData): Promise<LinkState> {
  const email = text(form, "email").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) {
    return { sent: false, email, error: "Enter a valid email address." };
  }
  const config = readConfig();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const origin = consoleOrigin(`${proto}://${host}`);
  if (config === null || origin === null) {
    return { sent: false, email, error: "Sign-in is not set up on this server yet." };
  }
  const next = safeNext(text(form, "next"));
  const supabase = await supabaseServer(config);
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next)}`,
    },
  });
  if (error !== null && error.status === 429) {
    return { sent: false, email, error: "Too many links asked for. Wait a minute and try again." };
  }
  return { sent: true, email, error: null };
}
