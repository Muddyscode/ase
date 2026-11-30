/**
 * Branded ids: plain strings at runtime, but the compiler will not let an
 * AccountId be passed where a TransactionId is expected. The domain never
 * generates ids; callers pass them in (ADR 0002, A8).
 */
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type WorkspaceId = Brand<string, "WorkspaceId">;
export type AccountId = Brand<string, "AccountId">;
export type TransactionId = Brand<string, "TransactionId">;

export const WorkspaceId = (value: string): WorkspaceId => value as WorkspaceId;
export const AccountId = (value: string): AccountId => value as AccountId;
export const TransactionId = (value: string): TransactionId => value as TransactionId;
