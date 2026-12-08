import { assertCurrency, type Currency } from "../money/currency";
import { InvalidAmountError, Money } from "../money/money";
import {
  AccountCurrencyMismatchError,
  AlreadyReversedError,
  CannotReverseReversalError,
  DuplicateAccountError,
  DuplicateTransactionError,
  InvalidAccountKindError,
  TransactionTooSmallError,
  UnbalancedTransactionError,
  UnknownAccountError,
  UnknownTransactionError,
  WorkspaceMismatchError,
  ZeroEntryError,
} from "./errors";
import type { AccountId, TransactionId, WorkspaceId } from "./ids";

/** Blueprint section 5: ledger_accounts.kind. `external` is the other side of money in and out (ADR 0009, 2.4). */
export const ACCOUNT_KINDS = [
  "wallet",
  "hold",
  "issuer_float",
  "fx_clearing",
  "fees",
  "external",
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export function isAccountKind(value: unknown): value is AccountKind {
  return typeof value === "string" && (ACCOUNT_KINDS as readonly string[]).includes(value);
}

/** One single-currency bucket of money inside a workspace. */
export interface Account {
  readonly id: AccountId;
  readonly workspaceId: WorkspaceId;
  readonly kind: AccountKind;
  readonly currency: Currency;
}

/** One line of money moving. Positive flows into the account, negative out of it. */
export interface Entry {
  readonly accountId: AccountId;
  readonly amount: Money;
}

/** What a caller asks to post. */
export interface NewTransaction {
  readonly id: TransactionId;
  readonly entries: readonly Entry[];
}

/** A posted transaction. Frozen: never edited, never removed. */
export interface Transaction {
  readonly id: TransactionId;
  readonly entries: readonly Entry[];
  /** Set only on reversals: the transaction this one cancels. */
  readonly reversalOf?: TransactionId;
}

/** Sum of entries per currency. A valid transaction has every sum at 0n. */
export function sumByCurrency(entries: readonly Entry[]): ReadonlyMap<Currency, bigint> {
  const sums = new Map<Currency, bigint>();
  for (const { amount } of entries) {
    sums.set(amount.currency, (sums.get(amount.currency) ?? 0n) + amount.minor);
  }
  return sums;
}

/**
 * The double-entry rules that need no accounts: at least two entries, no
 * zero amounts, and every currency sums to exactly zero.
 */
export function assertBalanced(entries: readonly Entry[]): void {
  if (entries.length < 2) {
    throw new TransactionTooSmallError(entries.length);
  }
  for (const entry of entries) {
    if (entry.amount.isZero()) {
      throw new ZeroEntryError(entry.accountId);
    }
  }
  const imbalances: Partial<Record<Currency, bigint>> = {};
  let balanced = true;
  for (const [currency, sum] of sumByCurrency(entries)) {
    if (sum !== 0n) {
      imbalances[currency] = sum;
      balanced = false;
    }
  }
  if (!balanced) {
    throw new UnbalancedTransactionError(imbalances);
  }
}

function freezeEntries(entries: readonly Entry[]): readonly Entry[] {
  return Object.freeze(
    entries.map((entry) => Object.freeze({ accountId: entry.accountId, amount: entry.amount })),
  );
}

/**
 * One workspace's double-entry ledger. Append-only: it can open accounts,
 * post transactions and reverse them, and nothing else. Balances are always
 * derived from entries, never stored.
 */
export class Ledger {
  readonly #accounts = new Map<AccountId, Account>();
  readonly #transactions: Transaction[] = [];
  readonly #byId = new Map<TransactionId, Transaction>();
  readonly #reversedBy = new Map<TransactionId, TransactionId>();

  constructor(readonly workspaceId: WorkspaceId) {}

  openAccount(account: Account): Account {
    if (account.workspaceId !== this.workspaceId) {
      throw new WorkspaceMismatchError(this.workspaceId, account.workspaceId);
    }
    if (this.#accounts.has(account.id)) {
      throw new DuplicateAccountError(account.id);
    }
    if (!isAccountKind(account.kind)) {
      // Guards untyped callers (later: rows read from the database).
      throw new InvalidAccountKindError(account.kind);
    }
    assertCurrency(account.currency);
    const frozen: Account = Object.freeze({
      id: account.id,
      workspaceId: account.workspaceId,
      kind: account.kind,
      currency: account.currency,
    });
    this.#accounts.set(frozen.id, frozen);
    return frozen;
  }

  account(id: AccountId): Account | undefined {
    return this.#accounts.get(id);
  }

  get accounts(): readonly Account[] {
    return Object.freeze([...this.#accounts.values()]);
  }

  get transactions(): readonly Transaction[] {
    return Object.freeze([...this.#transactions]);
  }

  transaction(id: TransactionId): Transaction | undefined {
    return this.#byId.get(id);
  }

  /** Validate and append. Throws, and changes nothing, if any rule fails. */
  post(request: NewTransaction): Transaction {
    return this.#append(request.id, request.entries, undefined);
  }

  /**
   * Cancel a posted transaction with a new one that negates every entry.
   * The original stays exactly as it was. A transaction can be reversed at
   * most once, and a reversal cannot itself be reversed.
   */
  reverse(originalId: TransactionId, reversalId: TransactionId): Transaction {
    const original = this.#byId.get(originalId);
    if (original === undefined) {
      throw new UnknownTransactionError(originalId);
    }
    if (original.reversalOf !== undefined) {
      throw new CannotReverseReversalError(originalId);
    }
    const reversedBy = this.#reversedBy.get(originalId);
    if (reversedBy !== undefined) {
      throw new AlreadyReversedError(originalId, reversedBy);
    }
    const negated = original.entries.map((entry) => ({
      accountId: entry.accountId,
      amount: entry.amount.negate(),
    }));
    const reversal = this.#append(reversalId, negated, originalId);
    this.#reversedBy.set(originalId, reversal.id);
    return reversal;
  }

  /** Derived: the sum of every entry ever posted to this account. */
  balanceOf(accountId: AccountId): Money {
    const account = this.#accounts.get(accountId);
    if (account === undefined) {
      throw new UnknownAccountError(accountId);
    }
    let minor = 0n;
    for (const txn of this.#transactions) {
      for (const entry of txn.entries) {
        if (entry.accountId === accountId) {
          minor += entry.amount.minor;
        }
      }
    }
    return Money.of(minor, account.currency);
  }

  /** Sum of all accounts per currency. Always zero for a valid ledger. */
  trialBalance(): ReadonlyMap<Currency, bigint> {
    return sumByCurrency(this.#transactions.flatMap((txn) => txn.entries));
  }

  #append(
    id: TransactionId,
    entries: readonly Entry[],
    reversalOf: TransactionId | undefined,
  ): Transaction {
    if (this.#byId.has(id)) {
      throw new DuplicateTransactionError(id);
    }
    for (const entry of entries) {
      if (!(entry.amount instanceof Money)) {
        // Guards untyped callers: a plain { minor, currency } object skipped validation.
        throw new InvalidAmountError(entry.amount);
      }
      const account = this.#accounts.get(entry.accountId);
      if (account === undefined) {
        throw new UnknownAccountError(entry.accountId);
      }
      if (account.currency !== entry.amount.currency) {
        throw new AccountCurrencyMismatchError(account.id, account.currency, entry.amount.currency);
      }
    }
    assertBalanced(entries);

    const frozenEntries = freezeEntries(entries);
    const txn: Transaction = Object.freeze(
      reversalOf === undefined
        ? { id, entries: frozenEntries }
        : { id, entries: frozenEntries, reversalOf },
    );
    this.#transactions.push(txn);
    this.#byId.set(id, txn);
    return txn;
  }
}
