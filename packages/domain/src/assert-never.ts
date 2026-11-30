/**
 * Exhaustiveness guard. Put it in the `default` branch of a switch over a
 * union: if a new member is added to the union and not handled, the call no
 * longer type-checks, so the compiler finds the missing case for us.
 * At runtime it throws, in case an unexpected value arrives from outside.
 */
export function assertNever(value: never, message = "Unexpected value"): never {
  throw new Error(`${message}: ${JSON.stringify(value)}`);
}
