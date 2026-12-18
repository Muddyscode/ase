import { describe, expect, it } from "vitest";
import { expiresIn, initials, limitToMinor, minorToTyped, personLabel, rolesFor } from "./roles";

describe("rolesFor", () => {
  it("offers a household only owner and approver (rule 9)", () => {
    expect(rolesFor("household")).toEqual(["owner", "approver"]);
  });
  it("offers every role to founders, businesses and an unset workspace", () => {
    expect(rolesFor("business")).toHaveLength(5);
    expect(rolesFor(null)).toHaveLength(5);
  });
});

describe("limitToMinor and minorToTyped", () => {
  it("reads whole naira with commas or a naira sign", () => {
    expect(limitToMinor("250,000")).toBe("25000000");
    expect(limitToMinor("₦ 5000")).toBe("500000");
  });
  it("refuses zero, kobo, words and leading zeros", () => {
    for (const bad of ["0", "12.50", "ten", "", "0500"]) expect(limitToMinor(bad)).toBeNull();
  });
  it("turns kobo back into what was typed", () => {
    expect(minorToTyped("25000000")).toBe("250,000");
    expect(minorToTyped("x")).toBe("");
  });
});

describe("personLabel and initials", () => {
  it("prefers the name, then the email, then Someone", () => {
    expect(personLabel({ name: " Ada Obi ", email: "a@x.ng" })).toBe("Ada Obi");
    expect(personLabel({ name: null, email: "a@x.ng" })).toBe("a@x.ng");
    expect(personLabel({ name: "", email: null })).toBe("Someone");
  });
  it("takes the first and last initials, ignoring the email's domain", () => {
    expect(initials("Ada Chioma Obi")).toBe("AO");
    expect(initials("tunde.bakare@example.com")).toBe("TB");
    expect(initials("Someone")).toBe("S");
  });
});

describe("expiresIn", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  it("counts whole days left", () => {
    expect(expiresIn("2026-12-25T12:00:00Z", now)).toBe("in 7 days");
    expect(expiresIn("2026-12-19T13:00:00Z", now)).toBe("tomorrow");
    expect(expiresIn("2026-12-18T20:00:00Z", now)).toBe("today");
    expect(expiresIn("2026-12-18T11:00:00Z", now)).toBe("expired");
  });
});
