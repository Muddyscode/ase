import { describe, expect, it } from "vitest";
import { fieldOf } from "./public-api";

describe("fieldOf", () => {
  it("reads the first field the API names", () => {
    expect(fieldOf([{ path: "callbackUrl", message: "Invalid URL" }])).toBe("callbackUrl");
    expect(
      fieldOf([
        { path: "a.b", message: "x" },
        { path: "c", message: "y" },
      ]),
    ).toBe("a");
  });

  it("gives nothing for anything else", () => {
    expect(fieldOf(null)).toBeNull();
    expect(fieldOf({ field: "name" })).toBeNull();
    expect(fieldOf([{ path: "", message: "x" }])).toBeNull();
    expect(fieldOf([{ message: "x" }])).toBeNull();
  });
});
