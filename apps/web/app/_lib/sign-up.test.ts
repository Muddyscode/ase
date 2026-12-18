import { describe, expect, it } from "vitest";
import {
  checkSignUp,
  cleanSource,
  hintsFrom,
  hintsFromToken,
  metadataFor,
  NO_HINTS,
} from "./sign-up";

const good = {
  name: "  Ada   Obi ",
  email: " Ada@Example.COM ",
  kind: "founder",
  wants: "Our cloud bills and the office internet.",
};

function token(payload: unknown): string {
  const b = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${b({ alg: "HS256" })}.${b(payload)}.sig`;
}

describe("checkSignUp", () => {
  it("tidies a good answer", () => {
    expect(checkSignUp(good)).toEqual({
      ok: true,
      values: {
        name: "Ada Obi",
        email: "ada@example.com",
        kind: "founder",
        wants: "Our cloud bills and the office internet.",
      },
    });
  });

  it("points at the first field to fix", () => {
    expect(checkSignUp({ ...good, name: " " })).toMatchObject({ ok: false, field: "name" });
    expect(checkSignUp({ ...good, name: "a".repeat(101) })).toMatchObject({ field: "name" });
    expect(checkSignUp({ ...good, email: "ada" })).toMatchObject({ field: "email" });
    expect(checkSignUp({ ...good, kind: "" })).toMatchObject({ field: "kind" });
    expect(checkSignUp({ ...good, kind: "operator" })).toMatchObject({ field: "kind" });
    expect(checkSignUp({ ...good, wants: "" })).toMatchObject({ field: "wants" });
    expect(checkSignUp({ ...good, wants: "x".repeat(501) })).toMatchObject({ field: "wants" });
  });

  it("takes every kind of workspace", () => {
    for (const kind of ["founder", "business", "household"]) {
      expect(checkSignUp({ ...good, kind }).ok).toBe(true);
    }
  });
});

describe("cleanSource", () => {
  it("keeps a plain source and drops anything else", () => {
    expect(cleanSource("LinkedIn")).toBe("linkedin");
    expect(cleanSource("x")).toBe("x");
    expect(cleanSource("news_letter-2")).toBe("news_letter-2");
    expect(cleanSource("")).toBeNull();
    expect(cleanSource(null)).toBeNull();
    expect(cleanSource("<script>")).toBeNull();
    expect(cleanSource("a".repeat(41))).toBeNull();
  });
});

describe("hints", () => {
  const values = {
    name: "Ada Obi",
    email: "ada@example.com",
    kind: "household" as const,
    wants: "Rent and school fees.",
  };

  it("round-trips through the metadata", () => {
    const meta = metadataFor(values, "x");
    expect(meta).toEqual({
      ase_name: "Ada Obi",
      ase_kind: "household",
      ase_wants: "Rent and school fees.",
      ase_source: "x",
    });
    expect(hintsFrom(meta)).toEqual({
      name: "Ada Obi",
      kind: "household",
      wants: "Rent and school fees.",
    });
    expect(metadataFor(values, null)).not.toHaveProperty("ase_source");
  });

  it("ignores odd values", () => {
    expect(hintsFrom(null)).toEqual(NO_HINTS);
    expect(hintsFrom({ ase_name: 7, ase_kind: "boss", ase_wants: "" })).toEqual(NO_HINTS);
    expect(hintsFrom({ ase_name: "a".repeat(101) }).name).toBeNull();
  });

  it("reads them out of an access token", () => {
    expect(hintsFromToken(token({ sub: "u", user_metadata: metadataFor(values, null) }))).toEqual({
      name: "Ada Obi",
      kind: "household",
      wants: "Rent and school fees.",
    });
    expect(hintsFromToken(token({ sub: "u" }))).toEqual(NO_HINTS);
    expect(hintsFromToken("not-a-token")).toEqual(NO_HINTS);
    expect(hintsFromToken("a.%%%.b")).toEqual(NO_HINTS);
    expect(hintsFromToken(undefined)).toEqual(NO_HINTS);
  });
});
