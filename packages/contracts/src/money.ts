// Money on the wire. Imports nothing internal, so ./index and ./v1 can share it.
import { z } from "zod";

export const CURRENCIES = ["NGN", "USD"] as const;

/**
 * Minor units as a string: "2000" is $20.00 or N20.00. JSON numbers lose
 * precision above 2^53, and money never passes through a float. Positive,
 * no leading zeros, at most 18 digits (always inside a signed 64-bit integer).
 */
export const minorUnits = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/, "a positive whole number of minor units, as a string");

export const amount = z.strictObject({
  minor: minorUnits,
  currency: z.enum(CURRENCIES),
});
export type WireAmount = z.infer<typeof amount>;
