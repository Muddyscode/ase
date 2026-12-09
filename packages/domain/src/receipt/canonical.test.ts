import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../test-support/sha256";
import { NotCanonicalError, canonicalJson, parseCanonical, type CanonicalValue } from "./canonical";

describe("the test SHA-256", () => {
  it("matches the standard vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("a".repeat(1000))).toBe(
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3",
    );
    // UTF-8, as Node and Postgres hash it.
    expect(sha256Hex("àṣẹ")).toBe(
      "343f980573ae7da924f3b90fb41a763f8a6c1ea23d705193323773d40d590b8b",
    );
  });
});

const canonicalValue: fc.Arbitrary<CanonicalValue> = fc.letrec<{ v: CanonicalValue }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.string({ unit: "binary" }),
    fc.boolean(),
    fc.constant(null),
    fc.array(tie("v"), { maxLength: 4 }),
    fc.dictionary(fc.string({ unit: "binary" }), tie("v"), { maxKeys: 4 }),
  ),
})).v;

describe("canonicalJson", () => {
  it("sorts keys, drops whitespace and quotes every number", () => {
    expect(canonicalJson({ b: "2", a: [true, null, "x"], "": { z: "1", y: "0" } })).toBe(
      '{"":{"y":"0","z":"1"},"a":[true,null,"x"],"b":"2"}',
    );
  });

  it("orders keys by UTF-16 code units, as RFC 8785 does", () => {
    // U+20AC is above U+0080; U+1F600 is a surrogate pair starting 0xD83D, below U+FB33.
    expect(canonicalJson({ "€": "1", "😀": "2", דּ: "3", "\u0080": "4" })).toBe(
      '{"\u0080":"4","€":"1","😀":"2","דּ":"3"}',
    );
  });

  it("refuses numbers, undefined and class instances", () => {
    expect(() => canonicalJson(1 as unknown as CanonicalValue)).toThrow(NotCanonicalError);
    expect(() => canonicalJson({ a: undefined } as unknown as CanonicalValue)).toThrow(
      NotCanonicalError,
    );
    expect(() => canonicalJson(new Date() as unknown as CanonicalValue)).toThrow(NotCanonicalError);
  });

  it("parses back to the same text, for any value", () => {
    fc.assert(
      fc.property(canonicalValue, (v) => {
        const text = canonicalJson(v);
        expect(canonicalJson(parseCanonical(text))).toBe(text);
      }),
    );
  });
});

describe("parseCanonical", () => {
  it.each([
    ['{"a": "1"}', "whitespace"],
    ['{"b":"1","a":"2"}', "keys out of order"],
    ['{"a":"1","a":"2"}', "a duplicate key"],
    ['{"a":1}', "a number"],
    ['"\\u0041"', "an escape JSON.stringify would not write"],
    ["{", "not JSON"],
  ])("refuses %s (%s)", (text) => {
    expect(() => parseCanonical(text)).toThrow(NotCanonicalError);
  });
});
