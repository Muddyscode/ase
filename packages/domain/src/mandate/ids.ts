/**
 * Branded ids for agents and mandates, same pattern as ledger/ids.ts: plain
 * strings at runtime, distinct types at compile time. Callers pass them in.
 */
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type AgentId = Brand<string, "AgentId">;
export type MandateId = Brand<string, "MandateId">;

export const AgentId = (value: string): AgentId => value as AgentId;
export const MandateId = (value: string): MandateId => value as MandateId;
