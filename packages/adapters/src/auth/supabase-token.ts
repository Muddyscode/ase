/**
 * Checks a Supabase Auth access token (ADR 0013, 2.2 and section 8).
 *
 * Exactly two kinds of token are accepted:
 *   - ES256 or RS256, checked against the project's published public keys
 *     (JWKS, fetched once and cached by jose);
 *   - HS256, checked against the project's shared secret, only when one is
 *     configured.
 * Every other algorithm, `none` included, is refused before any key is
 * looked at. The issuer, the audience ("authenticated"), the expiry and the
 * role must all match, and `sub` must be a uuid. Any failure is null: the
 * caller never learns why, and neither does whoever sent the token.
 */
import type { Identity, IdentityVerifier, TokenVerifier } from "@ase/application";
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";

const ASYMMETRIC = ["ES256", "RS256"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Allow for a little clock difference between Supabase and us. */
const CLOCK_TOLERANCE_S = 30;

export interface SupabaseTokenOptions {
  /** https://<project-ref>.supabase.co, no trailing slash. */
  readonly projectUrl: string;
  /** The legacy shared secret; leave out to refuse every HS256 token. */
  readonly jwtSecret?: string;
  /** Tests: the public keys, instead of fetching the JWKS. */
  readonly keys?: JWTVerifyGetKey;
  /** Tests: "now" for the expiry check. */
  readonly now?: () => Date;
}

export function supabaseTokenVerifier(
  options: SupabaseTokenOptions,
): TokenVerifier & IdentityVerifier {
  const base = options.projectUrl.replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(base) && options.keys === undefined) {
    throw new Error("projectUrl must be the https address of the Supabase project");
  }
  const issuer = `${base}/auth/v1`;
  const keys =
    options.keys ??
    createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
      timeoutDuration: 3_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  const secret =
    options.jwtSecret !== undefined && options.jwtSecret.length >= 32
      ? new TextEncoder().encode(options.jwtSecret)
      : null;
  const common = {
    issuer,
    audience: "authenticated",
    clockTolerance: CLOCK_TOLERANCE_S,
  };

  const check = (payload: JWTPayload): Identity | null => {
    const sub = payload.sub;
    if (typeof sub !== "string" || !UUID.test(sub)) return null;
    if (payload["role"] !== "authenticated") return null;
    if (typeof payload.exp !== "number") return null;
    const email = payload["email"];
    // Shown to the operator only; never used to decide anything.
    const ok = typeof email === "string" && email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email);
    return { userId: sub, email: ok ? email : null };
  };

  const identify = async (token: string): Promise<Identity | null> => {
    try {
      const { alg } = decodeProtectedHeader(token);
      if (alg === "ES256" || alg === "RS256") {
        const { payload } = await jwtVerify(token, keys, {
          ...common,
          ...(options.now === undefined ? {} : { currentDate: options.now() }),
          algorithms: [...ASYMMETRIC],
        });
        return check(payload);
      }
      if (alg === "HS256" && secret !== null) {
        const { payload } = await jwtVerify(token, secret, {
          ...common,
          ...(options.now === undefined ? {} : { currentDate: options.now() }),
          algorithms: ["HS256"],
        });
        return check(payload);
      }
      return null;
    } catch {
      return null;
    }
  };

  return {
    identify,
    async verify(token) {
      return (await identify(token))?.userId ?? null;
    },
  };
}
