import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Currency } from "../money/currency";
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
import { AccountId, TransactionId, WorkspaceId } from "./ids";
import {
  Ledger,
  sumByCurrency,
  type Account,
  type AccountKind,
  type Entry,
  type Transaction,
} from "./ledger";

const WS = WorkspaceId("ws_1");
const ngn = (minor: bigint) => Money.of(minor, "NGN");
const usd = (minor: bigint) => Money.of(minor, "USD");

const ACCOUNTS: ReadonlyArray<[string, AccountKind, Currency]> = [
  ["wallet", "wallet", "NGN"],
  ["hold", "hold", "NGN"],
  ["fees", "fees", "NGN"],
  ["fx_ngn", "fx_clearing", "NGN"],
  ["fx_usd", "fx_clearing", "USD"],
  ["float_usd", "issuer_float", "USD"],
];

function freshLedger(): Ledger {
  const ledger = new Ledger(WS);
  for (const [id, kind, currency] of ACCOUNTS) {
    ledger.openAccount({ id: AccountId(id), workspaceId: WS, kind, currency });
  }
  return ledger;
}

const entry = (account: string, amount: Money): Entry => ({
  accountId: AccountId(account),
  amount,
});
const txnId = (n: number | string) => TransactionId(`txn_${n}`);

describe("Ledger posting", () => {
  it("posts a balanced NGN transaction and derives balances from entries", () => {
    const ledger = freshLedger();
    ledger.post({
      id: txnId(1),
      entries: [entry("wallet", ngn(-500_000n)), entry("hold", ngn(500_000n))],
    });
    expect(ledger.balanceOf(AccountId("wallet")).minor).toBe(-500_000n);
    expect(ledger.balanceOf(AccountId("hold")).minor).toBe(500_000n);
  });

  it("balances a cross-currency card funding through fx_clearing", () => {
    const ledger = freshLedger();
    const txn = ledger.post({
      id: txnId("fund"),
      entries: [
        entry("hold", ngn(-3_200_000n)),
        entry("fx_ngn", ngn(3_200_000n)),
        entry("fx_usd", usd(-2_000n)),
        entry("float_usd", usd(2_000n)),
      ],
    });
    expect(sumByCurrency(txn.entries)).toEqual(
      new Map<Currency, bigint>([
        ["NGN", 0n],
        ["USD", 0n],
      ]),
    );
    expect(ledger.balanceOf(AccountId("float_usd")).equals(usd(2_000n))).toBe(true);
  });

  it("lets the same account appear twice; its entries add up", () => {
    const ledger = freshLedger();
    ledger.post({
      id: txnId(1),
      entries: [entry("wallet", ngn(-300n)), entry("hold", ngn(200n)), entry("hold", ngn(100n))],
    });
    expect(ledger.balanceOf(AccountId("hold")).minor).toBe(300n);
  });

  it("returns zero for an account with no entries", () => {
    expect(freshLedger().balanceOf(AccountId("fees")).isZero()).toBe(true);
  });
});

describe("Ledger rejects, and changes nothing", () => {
  const cases: ReadonlyArray<[string, Entry[], new (...args: never[]) => Error]> = [
    ["no entries", [], TransactionTooSmallError],
    ["one entry", [entry("wallet", ngn(1n))], TransactionTooSmallError],
    ["a zero entry", [entry("wallet", ngn(0n)), entry("hold", ngn(0n))], ZeroEntryError],
    [
      "unbalanced NGN",
      [entry("wallet", ngn(-100n)), entry("hold", ngn(99n))],
      UnbalancedTransactionError,
    ],
    [
      "currencies netted against each other",
      [entry("hold", ngn(-100n)), entry("float_usd", usd(100n))],
      UnbalancedTransactionError,
    ],
    ["an unknown account", [entry("nope", ngn(-1n)), entry("hold", ngn(1n))], UnknownAccountError],
    [
      "USD posted to an NGN account",
      [entry("wallet", usd(-1n)), entry("float_usd", usd(1n))],
      AccountCurrencyMismatchError,
    ],
  ];

  it.each(cases)("rejects %s", (_name, entries, ErrorType) => {
    const ledger = freshLedger();
    expect(() => ledger.post({ id: txnId(1), entries })).toThrow(ErrorType);
    expect(ledger.transactions).toHaveLength(0);
    expect(ledger.transaction(txnId(1))).toBeUndefined();
  });

  it("rejects a plain object pretending to be Money", () => {
    const fake = { minor: 1n, currency: "NGN" } as unknown as Money;
    expect(() =>
      freshLedger().post({
        id: txnId(1),
        entries: [entry("wallet", fake), entry("hold", ngn(-1n))],
      }),
    ).toThrow(InvalidAmountError);
  });

  it("reports how far off an unbalanced transaction is", () => {
    try {
      freshLedger().post({
        id: txnId(1),
        entries: [entry("wallet", ngn(-100n)), entry("hold", ngn(90n))],
      });
      expect.unreachable();
    } catch (error) {
      const e = error as UnbalancedTransactionError;
      expect(e.code).toBe("unbalanced_transaction");
      expect(e.imbalances).toEqual({ NGN: -10n });
    }
  });

  it("rejects posting the same transaction id twice", () => {
    const ledger = freshLedger();
    const entries = [entry("wallet", ngn(-1n)), entry("hold", ngn(1n))];
    ledger.post({ id: txnId(1), entries });
    expect(() => ledger.post({ id: txnId(1), entries })).toThrow(DuplicateTransactionError);
    expect(ledger.transactions).toHaveLength(1);
  });
});

describe("Ledger accounts", () => {
  it("rejects an account from another workspace", () => {
    const ledger = new Ledger(WS);
    expect(() =>
      ledger.openAccount({
        id: AccountId("x"),
        workspaceId: WorkspaceId("ws_other"),
        kind: "wallet",
        currency: "NGN",
      }),
    ).toThrow(WorkspaceMismatchError);
  });

  it("rejects opening the same account twice", () => {
    const ledger = freshLedger();
    const again: Account = {
      id: AccountId("wallet"),
      workspaceId: WS,
      kind: "wallet",
      currency: "NGN",
    };
    expect(() => ledger.openAccount(again)).toThrow(DuplicateAccountError);
  });

  it("rejects an account kind outside the blueprint's five", () => {
    const bogus = {
      id: AccountId("x"),
      workspaceId: WS,
      kind: "external",
      currency: "NGN",
    } as unknown as Account; // simulates an untyped caller, e.g. a database row
    expect(() => new Ledger(WS).openAccount(bogus)).toThrow(InvalidAccountKindError);
  });

  it("rejects the balance of an unknown account", () => {
    expect(() => freshLedger().balanceOf(AccountId("nope"))).toThrow(UnknownAccountError);
  });

  it("lists frozen accounts", () => {
    const accounts = freshLedger().accounts;
    expect(accounts).toHaveLength(ACCOUNTS.length);
    expect(Object.isFrozen(accounts)).toBe(true);
    expect(accounts.every((a) => Object.isFrozen(a))).toBe(true);
  });
});

describe("Ledger is append-only", () => {
  it("freezes posted transactions, their entries and the list", () => {
    const ledger = freshLedger();
    const txn = ledger.post({
      id: txnId(1),
      entries: [entry("wallet", ngn(-1n)), entry("hold", ngn(1n))],
    });
    expect(Object.isFrozen(txn)).toBe(true);
    expect(Object.isFrozen(txn.entries)).toBe(true);
    expect(txn.entries.every((e) => Object.isFrozen(e))).toBe(true);
    expect(Object.isFrozen(ledger.transactions)).toBe(true);
    expect(() => (ledger.transactions as Transaction[]).pop()).toThrow(TypeError);
  });

  it("is not affected when the caller mutates the array it posted", () => {
    const ledger = freshLedger();
    const entries = [entry("wallet", ngn(-1n)), entry("hold", ngn(1n))];
    ledger.post({ id: txnId(1), entries });
    entries.push(entry("hold", ngn(1_000n)));
    expect(ledger.balanceOf(AccountId("hold")).minor).toBe(1n);
  });
});

describe("Reversals", () => {
  function postedLedger() {
    const ledger = freshLedger();
    ledger.post({ id: txnId(1), entries: [entry("wallet", ngn(-700n)), entry("hold", ngn(700n))] });
    return ledger;
  }

  it("adds a new negating transaction that points at the original", () => {
    const ledger = postedLedger();
    const reversal = ledger.reverse(txnId(1), txnId("1r"));
    expect(reversal.reversalOf).toBe(txnId(1));
    expect(reversal.entries.map((e) => e.amount.minor)).toEqual([700n, -700n]);
    expect(ledger.transactions).toHaveLength(2);
    expect(ledger.transaction(txnId(1))?.entries.map((e) => e.amount.minor)).toEqual([-700n, 700n]);
    expect(ledger.balanceOf(AccountId("hold")).isZero()).toBe(true);
  });

  it("refuses to reverse twice", () => {
    const ledger = postedLedger();
    ledger.reverse(txnId(1), txnId("1r"));
    expect(() => ledger.reverse(txnId(1), txnId("1r2"))).toThrow(AlreadyReversedError);
  });

  it("refuses to reverse a reversal", () => {
    const ledger = postedLedger();
    ledger.reverse(txnId(1), txnId("1r"));
    expect(() => ledger.reverse(txnId("1r"), txnId("1rr"))).toThrow(CannotReverseReversalError);
  });

  it("refuses to reverse an unknown transaction", () => {
    expect(() => freshLedger().reverse(txnId(9), txnId("9r"))).toThrow(UnknownTransactionError);
  });

  it("refuses a reversal id that is already used, and stays reversible", () => {
    const ledger = postedLedger();
    expect(() => ledger.reverse(txnId(1), txnId(1))).toThrow(DuplicateTransactionError);
    expect(ledger.reverse(txnId(1), txnId("1r")).reversalOf).toBe(txnId(1));
  });
});

// ---------------------------------------------------------------- properties

const NGN_ACCOUNTS = ACCOUNTS.filter(([, , c]) => c === "NGN").map(([id]) => id);
const USD_ACCOUNTS = ACCOUNTS.filter(([, , c]) => c === "USD").map(([id]) => id);

/** One currency leg: some positive amounts, balanced by one negative entry. */
function leg(accounts: readonly string[], currency: Currency) {
  return fc
    .record({
      sources: fc.array(
        fc.record({
          account: fc.constantFrom(...accounts),
          minor: fc.bigInt({ min: 1n, max: 10n ** 12n }),
        }),
        { minLength: 1, maxLength: 5 },
      ),
      sink: fc.constantFrom(...accounts),
    })
    .map(({ sources, sink }) => {
      const entries = sources.map((s) => entry(s.account, Money.of(s.minor, currency)));
      const total = sources.reduce((sum, s) => sum + s.minor, 0n);
      return [...entries, entry(sink, Money.of(-total, currency))];
    });
}

/** Any balanced transaction: one or two currency legs, shuffled, maybe sign-flipped. */
const balancedEntries = fc
  .record({
    ngn: fc.option(leg(NGN_ACCOUNTS, "NGN"), { nil: undefined }),
    usd: fc.option(leg(USD_ACCOUNTS, "USD"), { nil: undefined }),
    flip: fc.boolean(),
  })
  .filter(({ ngn: n, usd: u }) => n !== undefined || u !== undefined)
  .chain(({ ngn: n, usd: u, flip }) => {
    const all = [...(n ?? []), ...(u ?? [])].map((e) =>
      flip ? { ...e, amount: e.amount.negate() } : e,
    );
    return fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length });
  });

describe("Ledger properties", () => {
  it("property: every generated balanced transaction posts and sums to zero per currency", () => {
    fc.assert(
      fc.property(balancedEntries, (entries) => {
        const txn = freshLedger().post({ id: txnId(1), entries });
        for (const sum of sumByCurrency(txn.entries).values()) {
          expect(sum).toBe(0n);
        }
      }),
    );
  });

  it("property: an extra non-zero entry always makes it unbalanced and rejected", () => {
    fc.assert(
      fc.property(
        balancedEntries,
        fc.constantFrom(...ACCOUNTS),
        fc.bigInt({ min: 1n, max: 10n ** 9n }),
        fc.boolean(),
        (entries, [account, , currency], minor, negative) => {
          const ledger = freshLedger();
          const extra = entry(account, Money.of(negative ? -minor : minor, currency));
          expect(() => ledger.post({ id: txnId(1), entries: [...entries, extra] })).toThrow(
            UnbalancedTransactionError,
          );
          expect(ledger.transactions).toHaveLength(0);
        },
      ),
    );
  });

  it("property: after any sequence of postings the trial balance is zero", () => {
    fc.assert(
      fc.property(fc.array(balancedEntries, { maxLength: 15 }), (batch) => {
        const ledger = freshLedger();
        batch.forEach((entries, i) => ledger.post({ id: txnId(i), entries }));
        for (const sum of ledger.trialBalance().values()) {
          expect(sum).toBe(0n);
        }
      }),
    );
  });

  it("property: posting then reversing returns every balance to where it was", () => {
    fc.assert(
      fc.property(
        fc.array(balancedEntries, { maxLength: 5 }),
        balancedEntries,
        (before, entries) => {
          const ledger = freshLedger();
          before.forEach((e, i) => ledger.post({ id: txnId(i), entries: e }));
          const snapshot = ACCOUNTS.map(([id]) => ledger.balanceOf(AccountId(id)).minor);

          ledger.post({ id: txnId("x"), entries });
          ledger.reverse(txnId("x"), txnId("xr"));

          expect(ACCOUNTS.map(([id]) => ledger.balanceOf(AccountId(id)).minor)).toEqual(snapshot);
        },
      ),
    );
  });
});
