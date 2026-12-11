"use server";

import { headers } from "next/headers";
import { readConfig, safeNext, siteOrigin } from "../_lib/settings";
import { supabaseServer } from "../_lib/supabase-server";

export interface SignInState {
  readonly sent: boolean;
  readonly email: string;
  readonly error: string | null;
}

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/**
 * Emails a one-time sign-in link (ADR 0013, Q2 a). Only people who already
 * have an account get one: shouldCreateUser is false, so this page cannot be
 * used to sign up. Membership of a workspace is still checked by the API.
 */
export async function sendMagicLink(_prev: SignInState, form: FormData): Promise<SignInState> {
  const email = text(form, "email").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) {
    return { sent: false, email, error: "Enter a valid email address." };
  }
  const config = readConfig();
  if (config === null) {
    return { sent: false, email, error: "Sign-in is not set up on this server yet." };
  }
  const next = safeNext(text(form, "next"));
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const origin = siteOrigin(`${proto}://${host}`);
  if (origin === null) {
    return { sent: false, email, error: "Sign-in is not set up on this server yet." };
  }
  const supabase = await supabaseServer(config);
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next)}`,
    },
  });
  // The same answer whether or not the address has an account, so this form
  // cannot be used to find out who uses Àṣẹ. Rate limits are the exception:
  // the person needs to know to wait.
  if (error !== null && error.status === 429) {
    return { sent: false, email, error: "Too many links asked for. Wait a minute and try again." };
  }
  return { sent: true, email, error: null };
}
