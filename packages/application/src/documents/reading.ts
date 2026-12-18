/**
 * Reading uploaded papers (ADR 0016 rules 27 and 28; ADR 0018, 4.11).
 *
 * The worker claims papers whose files have arrived, downloads each one,
 * checks it is the file that was uploaded, and asks Claude what it says.
 * What comes back is only a suggestion until a person checks it. Card
 * numbers are taken out before anything is stored.
 */
import { instant } from "@ase/domain";
import type { Clock } from "../ports";
import { utcMonthStart } from "../intents/submit-spend-intent";
import type {
  BytesHasher,
  FileFetcher,
  JsonObject,
  PaperReadOutbox,
  PaperReader,
  PaperToRead,
  ReadOutcome,
} from "./ports";

/** Papers read at once in one tick. */
export const PAPER_READ_BATCH = 2;
/**
 * A claimed paper belongs to one worker for this long. Longer than any tick,
 * so two ticks never read the same paper at once.
 */
export const PAPER_READ_LEASE_MS = 120_000;
/** The wait before the second and the third try. */
export const PAPER_RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000] as const;
/** The biggest suggestion kept, as JSON text. */
export const MAX_SUGGESTION_CHARS = 60_000;

export const CARD_NUMBER_REMOVED = "[card number removed]";

export interface ReadPapersDeps {
  readonly outbox: PaperReadOutbox;
  readonly files: FileFetcher;
  readonly reader: PaperReader;
  readonly hasher: BytesHasher;
  readonly clock: Clock;
}

export interface PaperReadReport {
  readonly read: number;
  readonly failed: number;
  readonly skipped: number;
  /** Put back to try again later. */
  readonly retrying: number;
}

const NONE: PaperReadReport = { read: 0, failed: 0, skipped: 0, retrying: 0 };

/** One round: claim a few papers and read them all at once, within the deadline. */
export async function readPapers(
  deps: ReadPapersDeps,
  deadlineMs: number,
  batch = PAPER_READ_BATCH,
): Promise<PaperReadReport> {
  const now = deps.clock.now();
  const papers = await deps.outbox.claim(batch, PAPER_READ_LEASE_MS, now);
  if (papers.length === 0) return NONE;
  // The cap is checked once for the round, so a round can go over it by its
  // own few reads (unit 30, decision 7).
  const allowed = await deps.outbox.readAllowed(utcMonthStart(now));
  const outcomes = await Promise.all(
    papers.map((p) =>
      allowed
        ? readOne(deps, p, deadlineMs)
        : Promise.resolve<ReadOutcome>({ kind: "skipped_cap" }),
    ),
  );
  const finished = await Promise.all(
    papers.map(async (p, i) => {
      const outcome = outcomes[i]!;
      try {
        await deps.outbox.finished(p.id, outcome);
        return outcome.kind;
      } catch {
        // The lease runs out and a later tick takes the paper again.
        return "retry" as const;
      }
    }),
  );
  return {
    read: finished.filter((k) => k === "done").length,
    failed: finished.filter((k) => k === "failed").length,
    skipped: finished.filter((k) => k === "skipped_cap").length,
    retrying: finished.filter((k) => k === "retry").length,
  };
}

async function readOne(
  deps: ReadPapersDeps,
  paper: PaperToRead,
  deadlineMs: number,
): Promise<ReadOutcome> {
  const started = deps.clock.now();
  const retry = (): ReadOutcome => {
    const wait = PAPER_RETRY_DELAYS_MS[Math.min(paper.attempts, 2) - 1] ?? PAPER_RETRY_DELAYS_MS[0];
    return { kind: "retry", at: instant(deps.clock.now() + wait) };
  };
  try {
    const file = await deps.files.fetch(paper.path, paper.sizeBytes, deadlineMs);
    if (file.kind === "error") return retry();
    // The bucket never removes a file, and finishing the upload saw it:
    // missing now is the storage service, so try again.
    if (file.kind === "missing") return retry();
    if (file.kind === "too_big") return { kind: "failed" };
    if (file.bytes.byteLength !== paper.sizeBytes) return { kind: "failed" };
    if ((await deps.hasher.sha256(file.bytes)) !== paper.sha256.toLowerCase()) {
      return { kind: "failed" };
    }
    const left = deadlineMs - (deps.clock.now() - started);
    if (left < 1_000) return retry();
    const reading = await deps.reader.read(
      { kind: paper.kind, mime: paper.mime, bytes: file.bytes },
      left,
      (usage) => {
        // A failed count must not lose the read; the call is still billed.
        deps.outbox.recordCall(paper.workspaceId, usage, true).catch(() => undefined);
      },
    );
    if (reading.kind === "error") return reading.transient ? retry() : { kind: "failed" };
    if (reading.kind !== "read") return { kind: "failed" };
    const suggestion = scrubCardNumbers(reading.fields);
    if (JSON.stringify(suggestion).length > MAX_SUGGESTION_CHARS) return { kind: "failed" };
    return { kind: "done", suggestion };
  } catch {
    return retry();
  }
}

/** Does the digit string pass the Luhn check that card numbers carry? */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// 13 to 19 digits, which may be split by single spaces or hyphens, as card
// numbers are printed. A 10-digit bank account number is never touched.
const DIGIT_RUN = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;

/** Take out anything shaped like a card number (never stored, CLAUDE.md). */
export function scrubText(text: string): string {
  return text.replace(DIGIT_RUN, (run) => {
    const digits = run.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)
      ? CARD_NUMBER_REMOVED
      : run;
  });
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubText(value);
  if (typeof value === "number") {
    // A long whole number read as a number could still be a card number.
    return Number.isSafeInteger(value) && scrubText(String(value)) !== String(value)
      ? CARD_NUMBER_REMOVED
      : value;
  }
  if (Array.isArray(value)) return value.map(scrubValue);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubValue(v)]));
  }
  return value;
}

export function scrubCardNumbers(fields: JsonObject): JsonObject {
  return scrubValue(fields) as JsonObject;
}
