/**
 * Repeating payments, for people (migration 0042; the 15 rules approved on
 * 18 December). The rules live in the use cases, the domain and the
 * database's triggers; these routes read the request and word the answer.
 *
 *   GET  /v1/repeating-payments                    everyone but developers
 *   POST /v1/repeating-payments                    owners set one up (rule 12)
 *   GET  /v1/repeating-payments/{id}
 *   POST /v1/repeating-payments/{id}/terms         owners change it (rule 3)
 *   POST /v1/repeating-payments/{id}/answer        approve or decline waiting terms
 *   POST /v1/repeating-payments/{id}/date-amounts  a bill's amount for one date (rule 5)
 *   POST /v1/repeating-payments/{id}/pause|resume|stop   owners and approvers (rule 11)
 *   POST /v1/repeating-payments/{id}/pass-limit   an owner passes the hard limits
 *                                                 that stop its next date (unit 61)
 *
 * Agent keys get 403: an agent can suggest one later but never starts one
 * (rule 12). Nothing here moves money; the runner does, from the approved terms.
 */
import type {
  AnswerRepeatingOutcome,
  ChangeOutcome,
  PassDateOutcome,
  RepeatingView,
  SetDateAmountOutcome,
  SetUpOutcome,
  StatusOutcome,
  StoredTerms,
} from "@ase/application";
import { v1, type ErrorCode } from "@ase/contracts";
import { HELD_FOR_MS, InvalidRepeatingError, type RepeatingTerms } from "@ase/domain";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { sessionTimes } from "./approvals.js";
import { readBody } from "./body.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_SUCH = "There is no such repeating payment in this workspace.";

const iso = (ms: number) => new Date(ms).toISOString();
const naira = (minor: bigint) => ({ minor: minor.toString(), currency: "NGN" as const });

/** The wire's field names for the domain's, so a 422 points at what was sent. */
const FIELD: Record<string, string> = {
  rail: "terms.kind",
  payeeId: "terms.payeeId",
  amountKind: "terms.upTo",
  amountMinor: "terms.amount",
  ceilingMinor: "terms.upTo",
  every: "terms.every",
  startsOn: "terms.startsOn",
  ends: "terms.ends",
  endsOn: "terms.ends.on",
  endCount: "terms.ends.count",
};

const termsIn = (t: v1.RepeatingTermsInput): RepeatingTerms => ({
  rail: t.kind,
  payeeId: t.payeeId.toLowerCase(),
  amountKind: t.upTo === undefined ? "fixed" : "up_to",
  amountMinor: BigInt(t.amount.minor),
  ceilingMinor: t.upTo === undefined ? null : BigInt(t.upTo.minor),
  every: t.every,
  startsOn: t.startsOn,
  ends: t.ends.kind,
  endsOn: t.ends.kind === "on_date" ? t.ends.on : null,
  endCount: t.ends.kind === "after_count" ? t.ends.count : null,
});

const termsWire = (t: StoredTerms): v1.RepeatingTermsWire => ({
  id: t.id,
  version: t.version,
  kind: t.rail,
  payeeId: t.payeeId,
  amount: naira(t.amountMinor),
  upTo: t.ceilingMinor === null ? null : naira(t.ceilingMinor),
  every: t.every,
  startsOn: t.startsOn,
  ends:
    t.ends === "on_date"
      ? { kind: "on_date", on: t.endsOn ?? t.startsOn }
      : t.ends === "after_count"
        ? { kind: "after_count", count: t.endCount ?? 1 }
        : { kind: "never" },
  state: t.state,
  proposedBy: t.proposedBy,
  createdAt: iso(t.createdAt),
  decidedAt: t.decidedAt === null ? null : iso(t.decidedAt),
  answers: t.answers.map((a) => ({ userId: a.userId, step: a.step, answer: a.answer })),
});

export const repeatingWire = (v: RepeatingView): v1.RepeatingItem => {
  const r = v.record;
  return {
    id: r.id,
    name: r.label,
    status: r.status,
    pauseReason: r.pauseReason,
    paidCount: r.paidCount,
    failuresInRow: r.failuresInRow,
    createdBy: r.createdBy,
    createdAt: iso(r.createdAt),
    endedAt: r.endedAt === null ? null : iso(r.endedAt),
    payee:
      r.payee === null
        ? null
        : { id: r.payee.id, name: r.payee.label, kind: r.payee.kind, status: r.payee.status },
    current: r.current === null ? null : termsWire(r.current),
    pending: r.pending === null ? null : termsWire(r.pending),
    next:
      v.nextDueOn === null || v.nextAmountMinor === null
        ? null
        : { dueOn: v.nextDueOn, amount: naira(v.nextAmountMinor), overCeiling: v.nextOverCeiling },
    dateAmounts: v.dateAmounts.map((d) => ({
      dueOn: d.dueOn,
      amount: naira(d.amountMinor),
      setBy: d.setBy,
    })),
    limitCheck:
      v.limitCheck === null
        ? null
        : {
            dueOn: v.limitCheck.dueOn,
            state: v.limitCheck.state,
            limits: [...v.limitCheck.limits],
            passed: [...v.limitCheck.passed],
            passedBy: v.limitCheck.passedBy,
            heldSince: v.limitCheck.heldSince === null ? null : iso(v.limitCheck.heldSince),
            declinesAt:
              v.limitCheck.heldSince === null ? null : iso(v.limitCheck.heldSince + HELD_FOR_MS),
          },
  };
};

type Problem = readonly [ContentfulStatusCode, ErrorCode, string, Record<string, unknown>?];

const PROBLEMS = {
  forbidden: [403, "forbidden", "Your role can't do this. Ask an owner."],
  not_found: [404, "not_found", NO_SUCH],
  bad_label: [422, "validation_failed", "A name is 1 to 60 characters.", { field: "name" }],
  payee_not_found: [
    422,
    "validation_failed",
    "There is no such payee in this workspace.",
    { field: "terms.payeeId" },
  ],
  payee_disabled: [
    422,
    "validation_failed",
    "This payee was replaced or switched off. Pick the current one.",
    { field: "terms.payeeId" },
  ],
  payee_wrong_kind: [
    422,
    "validation_failed",
    "A transfer goes to a bank payee and a bill to a biller.",
    { field: "terms.payeeId" },
  ],
  payee_name_differs: [
    422,
    "validation_failed",
    "That isn't the name the bank gave for this account. Read it again before you confirm.",
    { field: "confirmPayeeName" },
  ],
  payee_must_wait: [
    422,
    "validation_failed",
    "This payee has to wait: new bank details for someone you already pay are always held, and a biller has no bank name to confirm.",
    { field: "confirmPayeeName" },
  ],
  confirm_fresh_sign_in: [
    401,
    "fresh_sign_in_required",
    "To skip the 24-hour wait you need to have signed in within 15 minutes. Sign in again.",
    { reason: "fresh_sign_in" },
  ],
  nothing_waiting: [409, "conflict", "Nothing is waiting for an answer on this payment."],
  already_waiting: [
    409,
    "conflict",
    "A change is already waiting for approval. Wait for the answer, or stop this one and set up a new one.",
  ],
  no_change: [422, "validation_failed", "These are the terms it already runs on."],
  nothing_to_pass: [
    409,
    "conflict",
    "No limit stops its next date, or that date is already being paid.",
  ],
  not_variable: [
    422,
    "validation_failed",
    "Only a bill with an 'up to' amount takes an amount for one date.",
  ],
  not_a_due_date: [
    422,
    "validation_failed",
    "That day isn't one of its coming payment dates.",
    { field: "dueOn" },
  ],
  bad_amount: [422, "validation_failed", "Amounts are 1 kobo or more.", { field: "amount" }],
  confirm_bank_details: [
    422,
    "decision_refused",
    "The payee's bank details changed. Confirm the new details to resume.",
    { reason: "confirm_bank_details" },
  ],
} satisfies Record<string, Problem>;

const REFUSED: Record<
  Extract<AnswerRepeatingOutcome, { kind: "refused" }>["why"],
  [ContentfulStatusCode, ErrorCode, string]
> = {
  not_an_approver: [403, "forbidden", "Only an owner or approver can answer."],
  prepared_it: [403, "forbidden", "You set this up, so someone else approves it."],
  // Only a supplier's bill answers with these two (ADR 0021).
  recorded_it: [403, "forbidden", "You recorded this bill, so someone else approves it."],
  supplier_stopped: [409, "conflict", "This supplier is stopped."],
  owner_first: [403, "forbidden", "This amount is above the ladder, so an owner answers first."],
  above_limit: [403, "forbidden", "This amount is above your approval limit."],
  already_answered: [409, "conflict", "You already answered."],
  declined: [409, "conflict", "Someone already declined it."],
  complete: [409, "conflict", "It already has every yes it needs."],
  no_price: [422, "decision_refused", "There's no naira amount to judge yet."],
  fresh_sign_in: [
    401,
    "fresh_sign_in_required",
    "Above ₦5,000,000 you need to have signed in within 15 minutes. Sign in again.",
  ],
};

type Outcome =
  | SetUpOutcome
  | ChangeOutcome
  | AnswerRepeatingOutcome
  | SetDateAmountOutcome
  | StatusOutcome
  | PassDateOutcome;

function answer(c: Context<MemberEnv>, out: Outcome) {
  switch (out.kind) {
    case "created":
      return c.json<v1.RepeatingSavedResponse>(
        { item: repeatingWire(out.item), approved: out.approved },
        201,
      );
    case "changed":
      return c.json<v1.RepeatingSavedResponse>({
        item: repeatingWire(out.item),
        approved: out.approved,
      });
    case "set":
      return c.json<v1.RepeatingDateAmountResponse>({
        item: repeatingWire(out.item),
        overCeiling: out.overCeiling,
      });
    case "approved":
    case "passed":
    case "awaiting_second":
    case "declined":
    case "moved":
      return c.json<v1.RepeatingItem>(repeatingWire(out.item));
    case "refused": {
      const [status, code, message] = REFUSED[out.why];
      return fail(c, status, code, message, { reason: out.why });
    }
    case "ended":
      return fail(c, 409, "conflict", `It is ${out.status}, so it doesn't change.`, {
        status: out.status,
      });
    case "cannot_move":
      return fail(c, 409, "conflict", `It can't do that while ${out.status}.`, {
        status: out.status,
      });
    case "forbidden":
    case "not_found":
    case "bad_label":
    case "payee_not_found":
    case "payee_disabled":
    case "payee_wrong_kind":
    case "payee_name_differs":
    case "payee_must_wait":
    case "confirm_fresh_sign_in":
    case "nothing_waiting":
    case "already_waiting":
    case "no_change":
    case "nothing_to_pass":
    case "not_variable":
    case "not_a_due_date":
    case "bad_amount":
    case "confirm_bank_details": {
      const [status, code, message, details] = PROBLEMS[out.kind] as Problem;
      return fail(c, status, code, message, details ?? null);
    }
  }
}

/** The domain checks terms and throws; the client learns which field. */
async function guarded(c: Context<MemberEnv>, run: () => Promise<Outcome>) {
  try {
    return answer(c, await run());
  } catch (error) {
    if (error instanceof InvalidRepeatingError) {
      return fail(c, 422, "validation_failed", error.message, {
        field: FIELD[error.field] ?? error.field,
      });
    }
    throw error;
  }
}

export function repeatingRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people = memberAuth(deps);
  const noKeys: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      c.header("Cache-Control", "no-store");
      return fail(
        c,
        403,
        "forbidden",
        "Agent keys can't set up repeating payments. A person does.",
      );
    }
    return people(c, next);
  };
  app.use("/repeating-payments", noKeys);
  app.use("/repeating-payments/*", noKeys);

  const idOf = (c: Context<MemberEnv>) => {
    const id = c.req.param("id") ?? "";
    return UUID.test(id) ? id.toLowerCase() : null;
  };

  /** The owner's yes to the bank's name, with the sign-in that backs it (unit 68, rule 2). */
  const confirmIn = async (c: Context<MemberEnv>, name: string | undefined) =>
    name === undefined ? null : { name, session: await sessionTimes(c, deps) };

  app.get("/repeating-payments", async (c) => {
    const out = await deps.repeating.list(c.get("member"));
    if (out.kind === "forbidden") return answer(c, out);
    return c.json<v1.RepeatingResponse>({ items: out.items.map(repeatingWire) });
  });

  app.post("/repeating-payments", async (c) => {
    const body = await readBody(c, v1.createRepeatingRequest);
    if (!body.ok) return body.response;
    const { name, terms, confirmPayeeName } = body.value;
    const confirm = await confirmIn(c, confirmPayeeName);
    return guarded(c, () =>
      deps.repeating.setUp(c.get("member"), { label: name, terms: termsIn(terms), confirm }),
    );
  });

  app.get("/repeating-payments/:id", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    const out = await deps.repeating.get(c.get("member"), id);
    if (out.kind !== "found") return answer(c, out);
    return c.json<v1.RepeatingItem>(repeatingWire(out.item));
  });

  app.post("/repeating-payments/:id/terms", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    const body = await readBody(c, v1.changeRepeatingRequest);
    if (!body.ok) return body.response;
    const confirm = await confirmIn(c, body.value.confirmPayeeName);
    return guarded(c, () =>
      deps.repeating.change(c.get("member"), id, termsIn(body.value.terms), confirm),
    );
  });

  app.post("/repeating-payments/:id/answer", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    const body = await readBody(c, v1.answerRepeatingRequest);
    if (!body.ok) return body.response;
    const session = await sessionTimes(c, deps);
    return answer(c, await deps.repeating.answer(c.get("member"), id, body.value.answer, session));
  });

  app.post("/repeating-payments/:id/date-amounts", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    const body = await readBody(c, v1.repeatingDateAmountRequest);
    if (!body.ok) return body.response;
    return answer(
      c,
      await deps.repeating.setDateAmount(c.get("member"), id, {
        dueOn: body.value.dueOn,
        amountMinor: BigInt(body.value.amount.minor),
      }),
    );
  });

  app.post("/repeating-payments/:id/pause", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    return answer(c, await deps.repeating.pause(c.get("member"), id));
  });

  app.post("/repeating-payments/:id/stop", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    return answer(c, await deps.repeating.stop(c.get("member"), id));
  });

  app.post("/repeating-payments/:id/resume", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    const body = await readBody(c, v1.resumeRepeatingRequest);
    if (!body.ok) return body.response;
    const confirm = body.value.confirmBankDetails === true;
    return answer(c, await deps.repeating.resume(c.get("member"), id, confirm));
  });

  app.post("/repeating-payments/:id/pass-limit", async (c) => {
    const id = idOf(c);
    if (id === null) return fail(c, 404, "not_found", NO_SUCH);
    return answer(c, await deps.repeating.passLimit(c.get("member"), id));
  });

  return app;
}
