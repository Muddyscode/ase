import {
  SignJWT,
  UnsecuredJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTVerifyGetKey,
} from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { supabaseTokenVerifier } from "./supabase-token";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
const ISSUER = `${PROJECT}/auth/v1`;
const USER = "6f1c2c0e-0000-4000-8000-000000000001";
const SECRET = "a-shared-secret-of-at-least-thirty-two-chars";
const NOW = new Date("2026-12-11T09:00:00Z");
const nowS = Math.floor(NOW.getTime() / 1000);

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
type PrivateKey = KeyPair["privateKey"];

let es: KeyPair;
let other: KeyPair;
let keys: JWTVerifyGetKey;

beforeAll(async () => {
  es = await generateKeyPair("ES256", { extractable: true });
  other = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(es.publicKey)), kid: "k1", alg: "ES256" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

type Claims = Record<string, unknown>;
const good: Claims = { sub: USER, role: "authenticated", aud: "authenticated", iss: ISSUER };

function signEs(claims: Claims, key: PrivateKey = es.privateKey, exp = nowS + 3600) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setIssuedAt(nowS - 10)
    .setExpirationTime(exp)
    .sign(key);
}

function signHs(claims: Claims, secret = SECRET) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(nowS - 10)
    .setExpirationTime(nowS + 3600)
    .sign(new TextEncoder().encode(secret));
}

const verifier = (jwtSecret?: string) =>
  supabaseTokenVerifier({
    projectUrl: PROJECT,
    keys,
    now: () => NOW,
    ...(jwtSecret === undefined ? {} : { jwtSecret }),
  });

describe("supabaseTokenVerifier", () => {
  it("accepts a good ES256 token and returns the user id", async () => {
    expect(await verifier().verify(await signEs(good))).toBe(USER);
  });

  it("identify keeps the email, and drops one that is not an email", async () => {
    expect(await verifier().identify(await signEs({ ...good, email: "ada@example.com" }))).toEqual({
      userId: USER,
      email: "ada@example.com",
      signedInAt: null,
      issuedAt: (nowS - 10) * 1000,
      aal: null,
    });
    expect(
      await verifier().identify(await signEs({ ...good, email: "not an email" })),
    ).toMatchObject({ userId: USER, email: null });
    expect(await verifier().identify("rubbish")).toBeNull();
  });

  it("identify reads the sign-in level, and only aal1 or aal2", async () => {
    expect(await verifier().identify(await signEs({ ...good, aal: "aal2" }))).toMatchObject({
      aal: "aal2",
    });
    expect(await verifier().identify(await signEs({ ...good, aal: "aal9" }))).toMatchObject({
      aal: null,
    });
  });

  it("identify reads the newest sign-in time from amr, and ignores bad entries", async () => {
    const amr = [
      { method: "password", timestamp: nowS - 3000 },
      { method: "otp", timestamp: nowS - 60 },
      { method: "bad", timestamp: "soon" },
    ];
    expect(await verifier().identify(await signEs({ ...good, amr }))).toMatchObject({
      signedInAt: (nowS - 60) * 1000,
    });
    expect(await verifier().identify(await signEs({ ...good, amr: "password" }))).toMatchObject({
      signedInAt: null,
    });
  });

  it("accepts HS256 only when the shared secret is configured", async () => {
    const token = await signHs(good);
    expect(await verifier().verify(token)).toBeNull();
    expect(await verifier(SECRET).verify(token)).toBe(USER);
    expect(await verifier(SECRET).verify(await signHs(good, `${SECRET}-other`))).toBeNull();
  });

  it("refuses alg none, whatever it claims", async () => {
    const token = new UnsecuredJWT(good)
      .setIssuedAt(nowS)
      .setExpirationTime(nowS + 60)
      .encode();
    expect(await verifier(SECRET).verify(token)).toBeNull();
  });

  it("refuses a token signed by another key", async () => {
    expect(await verifier().verify(await signEs(good, other.privateKey))).toBeNull();
  });

  it("refuses an expired token", async () => {
    expect(await verifier().verify(await signEs(good, es.privateKey, nowS - 120))).toBeNull();
  });

  it.each([
    ["another issuer", { ...good, iss: "https://evil.supabase.co/auth/v1" }],
    ["another audience", { ...good, aud: "anon" }],
    ["the anon role", { ...good, role: "anon" }],
    ["the service role", { ...good, role: "service_role" }],
    ["no subject", { role: "authenticated", aud: "authenticated", iss: ISSUER }],
    ["a subject that is not a uuid", { ...good, sub: "admin" }],
  ])("refuses %s", async (_name, claims) => {
    expect(await verifier().verify(await signEs(claims))).toBeNull();
  });

  it("refuses rubbish without throwing", async () => {
    for (const t of ["", "abc", "a.b.c", "x".repeat(5000)]) {
      expect(await verifier(SECRET).verify(t)).toBeNull();
    }
  });

  it("will not start with a project address that is not https", () => {
    expect(() => supabaseTokenVerifier({ projectUrl: "http://example.com" })).toThrow();
  });
});
