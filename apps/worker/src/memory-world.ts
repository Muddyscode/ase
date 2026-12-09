/* eslint-disable @typescript-eslint/require-await -- in-memory world: async to match the ChaosWorld interface that Postgres implements. */
/** The chaos world on the in-memory store, which copies the database's rules (migration 0013). */
import { memoryExecution, type MemoryExecutionOptions } from "@ase/application/test-support";
import { Money, instant, type Instant, type IntentId, type WorkspaceId } from "@ase/domain";
import type { ChaosWorld, Observed, Run } from "./chaos";
import { sha256Hex } from "./wiring";

const WS = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const TRANSFER = "33333333-3333-4333-8333-333333333333";
const MANDATE = "44444444-4444-4444-8444-444444444444";
const PAYEE = "55555555-5555-4555-8555-555555555555";

export const CARD_USD = 50_00n;
export const CARD_NGN = 76_920_00n;
/** N1,538.40 per dollar: 50 dollars cost exactly N76,920.00. */
export const CARD_RATE_MICRO = 153_840_000_000n;
export const TRANSFER_NGN = 25_000_00n;
export const TOP_UP = 200_000_00n;

export function memoryWorld(options: MemoryExecutionOptions = {}): ChaosWorld {
  const mem = memoryExecution({ receipts: { sha256Hex }, ...options });
  const sum = (currency: "NGN" | "USD") =>
    mem.state.entries.filter((e) => e.currency === currency).reduce((s, e) => s + e.minor, 0n);
  return {
    store: mem.store,
    health: mem.health,
    receipts: mem.receipts,
    async newRun(now: Instant): Promise<Run> {
      mem.topUp(WS, TOP_UP);
      mem.state.payees.push({
        id: PAYEE,
        workspaceId: WS,
        target: {
          kind: "bank_account",
          bankCode: "058",
          accountNumber: "0123456789",
          accountName: "EMEKA OKONKWO",
        },
      });
      const common = { workspaceId: WS, mandateId: MANDATE, task: "chaos" };
      mem.approve(
        {
          ...common,
          id: CARD,
          rail: "card",
          amountMinor: CARD_USD,
          currency: "USD",
          merchant: "openai.com",
          payeeId: null,
          quote: { sellMinor: CARD_NGN, buyMinor: CARD_USD, rateMicro: CARD_RATE_MICRO },
        },
        now,
      );
      mem.approve(
        {
          ...common,
          id: TRANSFER,
          rail: "transfer",
          amountMinor: TRANSFER_NGN,
          currency: "NGN",
          merchant: null,
          payeeId: PAYEE,
          quote: null,
        },
        now,
      );
      return {
        workspaceId: WS as WorkspaceId,
        cardIntentId: CARD as IntentId,
        transferIntentId: TRANSFER as IntentId,
        topUp: TOP_UP,
        cardNaira: CARD_NGN,
        cardQuote: {
          sell: Money.of(CARD_NGN, "NGN"),
          buy: Money.of(CARD_USD, "USD"),
          rateMicro: CARD_RATE_MICRO,
        },
        transferNaira: TRANSFER_NGN,
      };
    },
    async nextDue() {
      const due = mem.state.jobs.filter((j) => j.status === "pending").map((j) => j.runAfter);
      return due.length === 0 ? null : instant(Math.min(...due));
    },
    async observe(run): Promise<Observed> {
      const s = mem.state;
      const status = (id: string) => s.intents.find((i) => i.id === id)?.status ?? "missing";
      const live = s.cards.filter((c) => c.intentId === run.cardIntentId && c.status !== "closed");
      const succeeded = (id: string) =>
        s.attempts.filter((a) => a.intentId === id && a.status === "succeeded").length;
      return {
        cardStatus: status(run.cardIntentId),
        transferStatus: status(run.transferIntentId),
        storedLiveCards: live.length,
        storedCardRefs: live.map((c) => c.cardRef),
        cardAttempts: s.attempts
          .filter((a) => a.intentId === run.cardIntentId)
          .map((a) => ({ key: a.key, status: a.status })),
        cardSucceeded: succeeded(run.cardIntentId),
        transferSucceeded: succeeded(run.transferIntentId),
        ledgerNgn: sum("NGN"),
        ledgerUsd: sum("USD"),
        wallet: mem.balance(WS, "wallet", "NGN"),
        hold: mem.balance(WS, "hold", "NGN"),
        pendingJobs: s.jobs.filter((j) => j.status === "pending").length,
        deadJobs: s.jobs.filter((j) => j.status === "dead").length,
        settlements: s.settlements
          .filter((x) => x.workspaceId === run.workspaceId)
          .reduce<Record<string, number>>((m, x) => ({ ...m, [x.kind]: (m[x.kind] ?? 0) + 1 }), {}),
        webhooksStored: s.webhooks.filter((w) => w.workspaceId === run.workspaceId).length,
      };
    },
  };
}
