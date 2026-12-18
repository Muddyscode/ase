import { describe, expect, it } from "vitest";
import { KEEP_MS, keep, kept, tokenFromHash } from "./token";

const TOKEN = "a".repeat(43);

describe("tokenFromHash", () => {
  it("reads a token from the fragment", () => {
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(TOKEN)).toBe(TOKEN);
  });

  it.each(["", "#", "#short", `#${TOKEN}/x`, `#${TOKEN}?y`, `#${"b".repeat(129)}`])(
    "refuses %s",
    (hash) => {
      expect(tokenFromHash(hash)).toBeNull();
    },
  );
});

describe("kept", () => {
  const now = 1_800_000_000_000;

  it("gives back a token kept within 7 days", () => {
    expect(kept(keep(TOKEN, now), now)).toBe(TOKEN);
    expect(kept(keep(TOKEN, now - KEEP_MS), now)).toBe(TOKEN);
  });

  it("drops a token kept longer than 7 days", () => {
    expect(kept(keep(TOKEN, now - KEEP_MS - 1), now)).toBeNull();
  });

  it.each([null, "", "nope", "{}", "[]", '{"token":"x","at":1}', `{"token":"${TOKEN}"}`])(
    "ignores %s",
    (stored) => {
      expect(kept(stored, now)).toBeNull();
    },
  );

  it("ignores a time from the future", () => {
    expect(kept(keep(TOKEN, now + 3_600_000), now)).toBeNull();
  });
});
