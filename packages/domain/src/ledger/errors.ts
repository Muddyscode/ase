import { DomainError } from "../errors";
import type { Currency } from "../money/currency";
import type { AccountId, TransactionId, WorkspaceId } from "./ids";

export class TransactionTooSmallError extends DomainError {
  readonly code = "transaction_too_small";

  constructor(readonly entryCount: number) {
    super(`A transaction needs at least 2 entries, got ${entryCount}`);
  }
}

export class ZeroEntryError extends DomainError {
  readonly code = "zero_entry";

  constructor(readonly accountId: AccountId) {
    super(`Entry for account ${accountId} has a zero amount`);
  }
}

export class UnbalancedTransactionError extends DomainError {
  readonly code = "unbalanced_transaction";

  constructor(readonly imbalances: Readonly<Partial<Record<Currency, bigint>>>) {
    super(
      `Entries must sum to zero per currency; off by ${Object.entries(imbalances)
        .map(([currency, minor]) => `${String(minor)} ${currency}`)
        .join(", ")}`,
    );
  }
}

export class UnknownAccountError extends DomainError {
  readonly code = "unknown_account";

  constructor(readonly accountId: AccountId) {
    super(`Account ${accountId} is not in this ledger`);
  }
}

export class DuplicateAccountError extends DomainError {
  readonly code = "duplicate_account";

  constructor(readonly accountId: AccountId) {
    super(`Account ${accountId} is already open in this ledger`);
  }
}

export class AccountCurrencyMismatchError extends DomainError {
  readonly code = "account_currency_mismatch";

  constructor(
    readonly accountId: AccountId,
    readonly accountCurrency: Currency,
    readonly entryCurrency: Currency,
  ) {
    super(`Account ${accountId} holds ${accountCurrency}, entry is in ${entryCurrency}`);
  }
}

export class InvalidAccountKindError extends DomainError {
  readonly code = "invalid_account_kind";

  constructor(readonly kind: unknown) {
    super(`Unknown ledger account kind: ${String(kind)}`);
  }
}

export class WorkspaceMismatchError extends DomainError {
  readonly code = "workspace_mismatch";

  constructor(
    readonly ledgerWorkspace: WorkspaceId,
    readonly accountWorkspace: WorkspaceId,
  ) {
    super(`Ledger is for workspace ${ledgerWorkspace}, account is in ${accountWorkspace}`);
  }
}

export class DuplicateTransactionError extends DomainError {
  readonly code = "duplicate_transaction";

  constructor(readonly transactionId: TransactionId) {
    super(`Transaction ${transactionId} has already been posted`);
  }
}

export class UnknownTransactionError extends DomainError {
  readonly code = "unknown_transaction";

  constructor(readonly transactionId: TransactionId) {
    super(`Transaction ${transactionId} has not been posted`);
  }
}

export class AlreadyReversedError extends DomainError {
  readonly code = "already_reversed";

  constructor(
    readonly transactionId: TransactionId,
    readonly reversedBy: TransactionId,
  ) {
    super(`Transaction ${transactionId} was already reversed by ${reversedBy}`);
  }
}

export class CannotReverseReversalError extends DomainError {
  readonly code = "cannot_reverse_reversal";

  constructor(readonly transactionId: TransactionId) {
    super(`Transaction ${transactionId} is itself a reversal; post a new transaction instead`);
  }
}
