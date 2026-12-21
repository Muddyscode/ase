import { v1 } from "@ase/contracts";

/**
 * Sign up (screen 13): name, work email, who Àṣẹ works for and what an agent
 * should pay for. Supabase keeps the answers on the new user as
 * `user_metadata`, which the person can change, so they are only ever used
 * as hints: to fill in the sandbox request and pick the first onboarding
 * answer. Nothing is decided from them.
 */

export type Kind = v1.Audience;

export interface SignUpValues {
  readonly name: string;
  readonly email: string;
  readonly kind: Kind;
  readonly wants: string;
}

export type SignUpField = "name" | "email" | "kind" | "wants";

export type SignUpCheck =
  | { readonly ok: true; readonly values: SignUpValues }
  | { readonly ok: false; readonly field: SignUpField; readonly error: string };

/** The same shape the sign-in form checks. */
export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export const NAME_MAX = 100;
/** The sandbox request takes up to 500 characters for this answer. */
export const WANTS_MAX = 500;

export function checkSignUp(raw: {
  name: string;
  email: string;
  kind: string;
  wants: string;
}): SignUpCheck {
  const name = raw.name.trim().replace(/\s+/g, " ");
  const email = raw.email.trim().toLowerCase();
  const wants = raw.wants.trim();
  if (name.length === 0 || name.length > NAME_MAX) {
    return { ok: false, field: "name", error: "Give your name, up to 100 characters." };
  }
  if (!EMAIL.test(email) || email.length > 254) {
    return { ok: false, field: "email", error: "Enter a valid email address." };
  }
  const kind = v1.audience.safeParse(raw.kind);
  if (!kind.success) {
    return { ok: false, field: "kind", error: "Pick who Àṣẹ will work for." };
  }
  if (wants.length === 0 || wants.length > WANTS_MAX) {
    return {
      ok: false,
      field: "wants",
      error: "Say in up to 500 characters what an agent should pay for.",
    };
  }
  return { ok: true, values: { name, email, kind: kind.data, wants } };
}

/**
 * Where the person came from, from `utm_source` (spec, "UTM tracking": the
 * first source is kept with each sign up). Short and plain, or nothing.
 */
export function cleanSource(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,39}$/.test(s) ? s : null;
}

/** What is stored on the new user. Keys are prefixed so they never clash. */
export function metadataFor(values: SignUpValues, source: string | null): Record<string, string> {
  return {
    ase_name: values.name,
    ase_kind: values.kind,
    ase_wants: values.wants,
    ...(source === null ? {} : { ase_source: source }),
  };
}

export interface SignUpHints {
  readonly name: string | null;
  readonly kind: Kind | null;
  readonly wants: string | null;
}

export const NO_HINTS: SignUpHints = { name: null, kind: null, wants: null };

function shortText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length === 0 || t.length > max ? null : t;
}

/** Reads the hints back out of `user_metadata`, ignoring anything odd. */
export function hintsFrom(meta: unknown): SignUpHints {
  if (typeof meta !== "object" || meta === null) return NO_HINTS;
  const m = meta as Record<string, unknown>;
  const kind = v1.audience.safeParse(m["ase_kind"]);
  return {
    name: shortText(m["ase_name"], NAME_MAX),
    kind: kind.success ? kind.data : null,
    wants: shortText(m["ase_wants"], WANTS_MAX),
  };
}

/**
 * The hints inside a Supabase access token. The token is not checked here:
 * the API checks every token it is sent, and these values only fill in a
 * form the person can change.
 */
export function hintsFromToken(token: string | null | undefined): SignUpHints {
  if (typeof token !== "string") return NO_HINTS;
  const part = token.split(".")[1];
  if (part === undefined || part.length === 0 || part.length > 16_384) return NO_HINTS;
  try {
    const json = Buffer.from(part, "base64url").toString("utf8");
    const claims: unknown = JSON.parse(json);
    if (typeof claims !== "object" || claims === null) return NO_HINTS;
    return hintsFrom((claims as Record<string, unknown>)["user_metadata"]);
  } catch {
    return NO_HINTS;
  }
}
