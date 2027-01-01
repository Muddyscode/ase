import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../test-support/sha256";
import {
  entryCanonical,
  maskTail,
  planEntry,
  receiptHashInput,
  verifyChain,
  verifyIntentEntries,
  type ChainCrypto,
  type ChainResult,
  type ReceiptFacts,
  type SealedEntry,
} from "./receipt";

// A stand-in signature for the domain tests: only a holder of the key's
// secret can make it, which is the one property the verifier relies on.
// The real Ed25519 signer is tested in adapters.
const SECRETS: Record<string, string> = { k1: "secret-one", k2: "secret-two" };
const sign = (keyId: string, message: string) =>
  sha256Hex(`sig\n${SECRETS[keyId] ?? "none"}\n${message}`);

const crypto = (opts: { checkSignatures?: boolean } = {}): ChainCrypto => ({
  sha256Hex,
  verifySignature(keyId, message, signature) {
    if (opts.checkSignatures === false) return "ok";
    if (SECRETS[keyId] === undefined) return "unknown_key";
    return sign(keyId, message) === signature ? "ok" : "bad";
  },
});

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER_WS = "22222222-2222-4222-8222-222222222222";

function facts(intentId: string, status: ReceiptFacts["status"], refunds = 0): ReceiptFacts {
  return {
    intent: {
      id: intentId,
      agentId: "agent-1",
      mandateId: "mandate-1",
      mandateVersion: 2,
      rail: "card",
      origin: "agent",
      amountMinor: 2000n,
      currency: "USD",
      merchant: "vercel.com",
      task: "Pay for hosting",
      reason: "Monthly plan, àṣẹ",
      submittedAt: "2026-12-09T10:00:00.000Z",
    },
    payee: null,
    decisions: [
      {
        outcome: "approve",
        checks: ["agent_active", "within_cap"],
        decidedBy: "engine",
        decidedAt: "2026-12-09T10:00:01.000Z",
        reason: null,
      },
    ],
    fx: {
      quoteId: "q-1",
      rateMicro: 1_600_000_000n,
      sellMinor: 3_200_000n,
      buyMinor: 2000n,
      lockedAt: "2026-12-09T10:00:01.000Z",
    },
    attempts: [
      { attemptNo: 1, provider: "mock_a", providerRef: "card-ref-1", status: "succeeded" },
    ],
    cards: [{ issuer: "mock_a", last4: "4242", limitMinor: 2000n, status: "closed" }],
    settlements: [
      { kind: "card_capture", amountMinor: 2000n, currency: "USD", at: "2026-12-09T11:00:00.000Z" },
      ...Array.from({ length: refunds }, () => ({
        kind: "card_refund",
        amountMinor: 500n,
        currency: "USD",
        at: "2026-12-10T09:00:00.000Z",
      })),
    ],
    ledgerTransactions: ["t-1", "t-2"],
    status,
  };
}

/** Seal entries the way the application does. */
function seal(
  chain: SealedEntry[],
  intentId: string,
  f: ReceiptFacts,
  keyId = "k1",
  ws = WS,
): SealedEntry {
  const prior = chain
    .filter((e) => e.intentId === intentId)
    .map((e) => ({ seq: e.seq, kind: e.kind, canonical: e.canonical }));
  const plan = planEntry(f, prior);
  if (plan.kind === "none") throw new Error("nothing to seal");
  const seq = BigInt(chain.length + 1);
  const prevHash = chain.at(-1)?.hash ?? null;
  const canonical = entryCanonical(
    {
      workspaceId: ws,
      seq,
      kind: plan.kind,
      intentId,
      receiptSeq: plan.kind === "addendum" ? plan.receiptSeq : null,
      sealedAt: "2026-12-09T12:00:00.000Z",
      changes: plan.kind === "addendum" ? plan.changes : [],
    },
    f,
  );
  const hash = sha256Hex(receiptHashInput({ workspaceId: ws, seq, prevHash, canonical }));
  const entry: SealedEntry = {
    workspaceId: ws,
    seq,
    kind: plan.kind,
    intentId,
    receiptSeq: plan.kind === "addendum" ? plan.receiptSeq : null,
    canonical,
    hash,
    prevHash,
    signature: sign(keyId, hash),
    keyId,
  };
  chain.push(entry);
  return entry;
}

/** A chain of `n` intents; some get refund addenda. */
function buildChain(n: number, addenda: readonly number[] = []): SealedEntry[] {
  const chain: SealedEntry[] = [];
  for (let i = 0; i < n; i++) {
    seal(chain, `intent-${i}`, facts(`intent-${i}`, "settled"));
    if (addenda.includes(i)) seal(chain, `intent-${i}`, facts(`intent-${i}`, "settled", 1));
  }
  return chain;
}

/** Each intent's facts now: what its latest entry must say. */
const currentOf = (chain: readonly SealedEntry[]): Map<string, ReceiptFacts> => {
  const out = new Map<string, ReceiptFacts>();
  for (const id of new Set(chain.map((e) => e.intentId))) {
    const refunds = chain.filter((e) => e.intentId === id && e.kind === "addendum").length;
    out.set(id, facts(id, "settled", refunds));
  }
  return out;
};

describe("planEntry", () => {
  it("seals a receipt at an outcome, and nothing before one", () => {
    expect(planEntry(facts("i", "settled"), [])).toEqual({ kind: "receipt" });
    expect(planEntry(facts("i", "blocked"), [])).toEqual({ kind: "receipt" });
    expect(planEntry(facts("i", "card_issued"), [])).toEqual({ kind: "none" });
    expect(planEntry(facts("i", "needs_attention"), [])).toEqual({ kind: "none" });
  });

  it("plans nothing when the facts have not changed, so a job run twice seals once", () => {
    const chain = buildChain(1);
    const prior = chain.map((e) => ({ seq: e.seq, kind: e.kind, canonical: e.canonical }));
    expect(planEntry(facts("intent-0", "settled"), prior)).toEqual({ kind: "none" });
  });

  it("plans an addendum for a refund, naming the receipt and what changed", () => {
    const chain = buildChain(1);
    const prior = chain.map((e) => ({ seq: e.seq, kind: e.kind, canonical: e.canonical }));
    expect(planEntry(facts("intent-0", "needs_attention", 1), prior)).toEqual({
      kind: "addendum",
      receiptSeq: 1n,
      changes: ["status:needs_attention", "settlement:card_refund"],
    });
  });

  it("compares with the latest entry, not the receipt", () => {
    const chain = buildChain(1, [0]);
    const prior = chain.map((e) => ({ seq: e.seq, kind: e.kind, canonical: e.canonical }));
    expect(planEntry(facts("intent-0", "settled", 1), prior)).toEqual({ kind: "none" });
  });
});

describe("a receipt's text", () => {
  it("never holds a full reference: only the last 4 characters", () => {
    expect(maskTail("45012345678")).toBe("*******5678");
    expect(maskTail("123")).toBe("***");
    const f: ReceiptFacts = {
      ...facts("i", "settled"),
      payee: {
        id: "p",
        kind: "biller",
        label: "Lights",
        accountLast4: null,
        billerId: "ikeja",
        customerRef: "45012345678",
      },
    };
    const text = entryCanonical(
      {
        workspaceId: WS,
        seq: 1n,
        kind: "receipt",
        intentId: "i",
        receiptSeq: null,
        sealedAt: "2026-12-09T12:00:00.000Z",
        changes: [],
      },
      f,
    );
    expect(text).toContain('"customer_ref":"*******5678"');
    expect(text).not.toContain("45012345678");
    expect(text).not.toMatch(/":\d/); // no JSON numbers anywhere
  });

  it("names an owner's yes past a limit, and reads as before without one", () => {
    const entry = {
      workspaceId: WS,
      seq: 1n,
      kind: "receipt" as const,
      intentId: "i",
      receiptSeq: null,
      sealedAt: "2026-12-09T12:00:00.000Z",
      changes: [],
    };
    const plain = facts("i", "settled");
    const passed: ReceiptFacts = {
      ...plain,
      intent: { ...plain.intent, ownerPass: { limits: ["period_budget"], by: "u-owner" } },
    };
    expect(entryCanonical(entry, passed)).toContain(
      '"owner_pass":{"by":"u-owner","limits":["period_budget"]}',
    );
    expect(entryCanonical(entry, plain)).not.toContain("owner_pass");
    expect(entryCanonical(entry, { ...plain, intent: { ...plain.intent, ownerPass: null } })).toBe(
      entryCanonical(entry, plain),
    );
  });
});

describe("a supplier bill's receipt", () => {
  it("names the bill and the week, and a receipt without one reads as before", () => {
    const entry = {
      workspaceId: WS,
      seq: 1n,
      kind: "receipt" as const,
      intentId: "i",
      receiptSeq: null,
      sealedAt: "2027-01-08T08:00:00.000Z",
      changes: [],
    };
    const plain = facts("i", "settled");
    const text = entryCanonical(entry, {
      ...plain,
      bill: {
        id: "b1",
        branch: "Yaba",
        invoiceNumber: "1042",
        dueOn: "2027-01-08",
        recordedBy: "u-tunde",
        weeklyAllowanceMinor: 15_000_000n,
        weekUsedMinor: 8_500_000n,
      },
    });
    expect(text).toContain(
      '"bill":{"branch":"Yaba","due_on":"2027-01-08","id":"b1","invoice_number":"1042","recorded_by":"u-tunde","week_used_minor":"8500000","weekly_allowance_minor":"15000000"}',
    );
    expect(entryCanonical(entry, { ...plain, bill: null })).toBe(entryCanonical(entry, plain));
  });
});

describe("verifyChain", () => {
  it("accepts an honest chain and returns its head", () => {
    const chain = buildChain(5, [1, 3]);
    const result = verifyChain(WS, chain, crypto(), currentOf(chain));
    expect(result).toEqual({ ok: true, entries: 7, head: chain.at(-1)?.hash });
    expect(verifyChain(WS, [], crypto())).toEqual({ ok: true, entries: 0, head: null });
  });

  it("accepts entries signed by an older key it still knows", () => {
    const chain: SealedEntry[] = [];
    seal(chain, "a", facts("a", "settled"), "k1");
    seal(chain, "b", facts("b", "settled"), "k2");
    expect(verifyChain(WS, chain, crypto()).ok).toBe(true);
  });

  it("finds a finished intent with no receipt (a deleted tail)", () => {
    const chain = buildChain(3);
    const result = verifyChain(WS, chain.slice(0, 2), crypto(), currentOf(chain));
    expect(result).toMatchObject({ ok: false, code: "missing_receipt", intentId: "intent-2" });
  });

  it("finds a deleted last addendum: the intent's latest entry no longer matches it", () => {
    const chain = buildChain(3, [2]);
    const result = verifyChain(WS, chain.slice(0, -1), crypto(), currentOf(chain));
    expect(result).toMatchObject({ ok: false, code: "stale_receipt", intentId: "intent-2" });
  });
});

describe("verifyIntentEntries", () => {
  const of = (chain: readonly SealedEntry[], id: string) => chain.filter((e) => e.intentId === id);

  it("accepts one intent's receipt and its addenda, signed with a known key", () => {
    const chain = buildChain(3, [1]);
    const mine = of(chain, "intent-1");
    expect(verifyIntentEntries(WS, "intent-1", mine, crypto())).toEqual({
      ok: true,
      entries: 2,
      head: mine.at(-1)?.hash,
    });
  });

  it("says nothing is sealed when there are no entries", () => {
    expect(verifyIntentEntries(WS, "intent-9", [], crypto())).toMatchObject({
      ok: false,
      code: "missing_receipt",
      seq: null,
    });
  });

  it("finds a changed body, a forged signature and an unknown key", () => {
    const mine = of(buildChain(2, [0]), "intent-0");
    const [receipt, addendum] = mine as [SealedEntry, SealedEntry];
    const edited = { ...addendum, canonical: addendum.canonical.replace("USD", "NGN") };
    expect(verifyIntentEntries(WS, "intent-0", [receipt, edited], crypto())).toMatchObject({
      ok: false,
      code: "hash_mismatch",
      seq: addendum.seq,
    });
    const forged = { ...receipt, signature: sign("k2", receipt.hash) };
    expect(verifyIntentEntries(WS, "intent-0", [forged], crypto())).toMatchObject({
      code: "bad_signature",
    });
    const unknown = { ...receipt, keyId: "k9" };
    expect(verifyIntentEntries(WS, "intent-0", [unknown], crypto())).toMatchObject({
      code: "unknown_key",
    });
  });

  it("refuses another intent's or workspace's entry, and an addendum with no receipt", () => {
    const chain = buildChain(2, [0]);
    const [r0, a0] = of(chain, "intent-0") as [SealedEntry, SealedEntry];
    const [r1] = of(chain, "intent-1") as [SealedEntry];
    expect(verifyIntentEntries(WS, "intent-0", [r0, r1], crypto())).toMatchObject({
      code: "body_mismatch",
    });
    expect(verifyIntentEntries(OTHER_WS, "intent-0", [r0], crypto())).toMatchObject({
      code: "wrong_workspace",
    });
    expect(verifyIntentEntries(WS, "intent-0", [a0], crypto())).toMatchObject({
      code: "orphan_addendum",
    });
    expect(verifyIntentEntries(WS, "intent-0", [r0, r0], crypto())).toMatchObject({
      code: "seq_gap",
    });
  });
});

// --- The done-when: any tampering fails verification ----------------------------

type Tamper = (chain: SealedEntry[], i: number, j: number) => SealedEntry[];

const replace = (chain: SealedEntry[], i: number, e: SealedEntry) =>
  chain.map((x, k) => (k === i ? e : x));

const flipChar = (s: string, at: number): string => {
  const k = at % s.length;
  const c = s.charCodeAt(k);
  const next = c === 0x22 || c === 0x5c ? "x" : String.fromCharCode(c === 0x61 ? 0x62 : 0x61);
  return s.slice(0, k) + (s[k] === next ? "c" : next) + s.slice(k + 1);
};

/** Recompute hashes (and keep the old signatures) from `from` on, as someone with database access could. */
function rehashFrom(chain: SealedEntry[], from: number): SealedEntry[] {
  const out = chain.slice(0, from);
  for (let k = from; k < chain.length; k++) {
    const e = chain[k] as SealedEntry;
    const prevHash = out.at(-1)?.hash ?? null;
    const hash = sha256Hex(receiptHashInput({ ...e, prevHash }));
    out.push({ ...e, prevHash, hash });
  }
  return out;
}

const TAMPERINGS: Record<string, Tamper> = {
  "change one character of the text": (c, i, j) =>
    replace(c, i, { ...c[i]!, canonical: flipChar(c[i]!.canonical, j) }),
  "change the amount": (c, i) =>
    replace(c, i, {
      ...c[i]!,
      canonical: c[i]!.canonical.replace('"amount_minor":"2000"', '"amount_minor":"200000"'),
    }),
  "change the hash": (c, i, j) => replace(c, i, { ...c[i]!, hash: flipChar(c[i]!.hash, j) }),
  "change prev_hash": (c, i, j) =>
    replace(c, i, { ...c[i]!, prevHash: i === 0 ? "0".repeat(64) : flipChar(c[i - 1]!.hash, j) }),
  "change seq": (c, i) => replace(c, i, { ...c[i]!, seq: c[i]!.seq + 7n }),
  "change the signature": (c, i, j) =>
    replace(c, i, { ...c[i]!, signature: flipChar(c[i]!.signature, j) }),
  "name an unknown key": (c, i) => replace(c, i, { ...c[i]!, keyId: "k9" }),
  "claim another key": (c, i) =>
    replace(c, i, { ...c[i]!, keyId: c[i]!.keyId === "k1" ? "k2" : "k1" }),
  "point the row at another intent": (c, i) => replace(c, i, { ...c[i]!, intentId: "intent-x" }),
  "turn a receipt into an addendum": (c, i) =>
    replace(c, i, {
      ...c[i]!,
      kind: c[i]!.kind === "receipt" ? "addendum" : "receipt",
      receiptSeq: c[i]!.kind === "receipt" ? 1n : null,
    }),
  "swap two entries": (c, i, j) => {
    const k = (i + 1 + (j % (c.length - 1))) % c.length;
    const out = [...c];
    [out[i], out[k]] = [out[k]!, out[i]!];
    return out;
  },
  "delete an entry": (c, i) => c.filter((_, k) => k !== i),
  "delete the tail from an entry on": (c, i) => c.slice(0, i),
  "insert a copy of an entry": (c, i) => [...c.slice(0, i + 1), c[i]!, ...c.slice(i + 1)],
  "move an entry to another workspace": (c, i) =>
    replace(c, i, { ...c[i]!, workspaceId: OTHER_WS }),
  "rewrite an entry and recompute every later hash": (c, i) =>
    rehashFrom(
      replace(c, i, {
        ...c[i]!,
        canonical: c[i]!.canonical.replace('"task":"Pay for hosting"', '"task":"Pay me"'),
      }),
      i,
    ),
  "re-sign a rewritten chain with a key of one's own": (c, i) => {
    SECRETS["k-attacker"] = "attacker";
    const rewritten = rehashFrom(
      replace(c, i, { ...c[i]!, canonical: c[i]!.canonical.replace("vercel.com", "evil.com") }),
      i,
    );
    return rewritten.map((e, k) =>
      k < i ? e : { ...e, keyId: "k-attacker", signature: sign("k-attacker", e.hash) },
    );
  },
};

describe("any tampering fails verification", () => {
  it.each(Object.keys(TAMPERINGS))("%s: always fails", (name) => {
    const tamper = TAMPERINGS[name] as Tamper;
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 12 }),
        fc.nat(),
        fc.nat(),
        fc.array(fc.nat({ max: 11 }), { maxLength: 4 }),
        (n, pick, j, addenda) => {
          const chain = buildChain(n, addenda);
          const i = pick % chain.length;
          const tampered = tamper(chain, i, j);
          // The attacker's own key is not one of ours.
          const ours = crypto();
          const known: ChainCrypto = {
            ...ours,
            verifySignature: (keyId, m, s) =>
              keyId === "k-attacker" ? "unknown_key" : ours.verifySignature(keyId, m, s),
          };
          const result: ChainResult = verifyChain(WS, tampered, known, currentOf(chain));
          expect(result.ok).toBe(false);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("the deliberate break: without signatures, a recomputed chain passes", () => {
    // Proves the test above can fail: the hash chain alone cannot stop
    // someone who can write to the database (ADR 0011, 2.2).
    const chain = buildChain(6, [2]);
    const forged = TAMPERINGS["rewrite an entry and recompute every later hash"]!(chain, 2, 0);
    expect(verifyChain(WS, forged, crypto(), currentOf(chain)).ok).toBe(false);
    expect(verifyChain(WS, forged, crypto({ checkSignatures: false }), currentOf(chain)).ok).toBe(
      true,
    );
  });

  it("names the first broken entry and why", () => {
    const chain = buildChain(5);
    const forged = TAMPERINGS["rewrite an entry and recompute every later hash"]!(chain, 2, 0);
    expect(verifyChain(WS, forged, crypto(), currentOf(chain))).toMatchObject({
      ok: false,
      code: "bad_signature",
      seq: 3n,
    });
    expect(verifyChain(WS, chain.slice(1), crypto())).toMatchObject({
      ok: false,
      code: "seq_gap",
      seq: 2n,
    });
  });
});
