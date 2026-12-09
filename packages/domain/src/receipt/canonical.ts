/**
 * Canonical JSON for receipts (ADR 0011, 2.3): one byte string per value,
 * so the bytes that are hashed are the bytes that are stored.
 *
 * A strict subset of JSON, encoded as RFC 8785 (JCS) encodes it: objects,
 * arrays, strings, true, false and null. No JSON numbers at all: every
 * number, money included, is a decimal string. Keys are sorted by UTF-16
 * code units, there is no whitespace, and strings are escaped exactly as
 * JSON.stringify escapes them.
 */
import { DomainError } from "../errors";

export type CanonicalValue =
  string | boolean | null | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };

export class NotCanonicalError extends DomainError {
  readonly code = "not_canonical";
}

const isPlainObject = (v: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** The one canonical encoding of `value`. Throws on anything outside the subset. */
export function canonicalJson(value: CanonicalValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return `[${(value as readonly CanonicalValue[]).map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (typeof value === "object" && isPlainObject(value)) {
    const obj = value as { readonly [key: string]: CanonicalValue };
    // Array.prototype.sort with no comparator orders by UTF-16 code units, as JCS does.
    const keys = Object.keys(obj).sort();
    return `{${keys
      .map((k) => {
        const v = obj[k];
        if (v === undefined) throw new NotCanonicalError(`key ${k} has no value`);
        return `${JSON.stringify(k)}:${canonicalJson(v)}`;
      })
      .join(",")}}`;
  }
  throw new NotCanonicalError(`not allowed in a receipt: ${typeof value}`);
}

function fromParsed(v: unknown): CanonicalValue {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") throw new NotCanonicalError("receipts hold no JSON numbers");
  if (Array.isArray(v)) return v.map(fromParsed);
  if (typeof v === "object") {
    const out: Record<string, CanonicalValue> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = fromParsed(x);
    return out;
  }
  throw new NotCanonicalError(`not allowed in a receipt: ${typeof v}`);
}

/**
 * Read canonical text back. Throws unless `text` is exactly the canonical
 * encoding of what it holds: no spacing, no reordered keys, no numbers.
 */
export function parseCanonical(text: string): CanonicalValue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new NotCanonicalError("not JSON");
  }
  const value = fromParsed(parsed);
  if (canonicalJson(value) !== text) throw new NotCanonicalError("not in canonical form");
  return value;
}
