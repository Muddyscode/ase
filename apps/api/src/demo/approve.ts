/**
 * pnpm approve <intentId> [--by <userId>] [--note "..."]
 *
 * A person approves an intent that is waiting for one (ADR 0012, Q7 a),
 * until the dashboard (Unit 12) does the same through the same use case.
 *
 *  - DATABASE_URL (the owner connection) only finds which workspace the
 *    intent is in, and its owners and approvers when --by is not given.
 *  - The approval itself runs as ase_app over APP_DATABASE_URL, inside that
 *    workspace: the approver must be a member, the budget is checked again,
 *    and a card's price is locked again first.
 *
 * Refuses anything but a local database or the ase-dev project, like the seed.
 */
import {
  mockFxProvider,
  parseNairaPerDollar,
  postgresDatabase,
  postgresIntentStore,
  systemTimer,
} from "@ase/adapters";
import { approveIntent, relockFxQuote, type ApproveOutcome } from "@ase/application";
import { WorkspaceId } from "@ase/domain";
import postgres from "postgres";
import { logFxUnavailable, systemClock } from "../deps.js";

const ASE_DEV_REF = "idekuqyudgoszffuytyt";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function die(message: string): never {
  console.error(message);
  process.exit(1);
}

function args(argv: readonly string[]) {
  let intentId: string | null = null;
  let by: string | null = null;
  let note: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--by") by = argv[++i] ?? die("--by needs a user id");
    else if (a === "--note") note = argv[++i] ?? die("--note needs text");
    else if (intentId === null) intentId = a;
    else die(`Unexpected argument: ${a}`);
  }
  if (intentId === null || !UUID.test(intentId)) {
    die('Usage: pnpm approve <intentId> [--by <userId>] [--note "why"]');
  }
  if (by !== null && !UUID.test(by)) die("--by must be a user id (a UUID).");
  if (note !== null && (note.trim() === "" || note.length > 1000)) {
    die("--note must be 1 to 1000 characters.");
  }
  return { intentId: intentId.toLowerCase(), by: by?.toLowerCase() ?? null, note };
}

function isDevDatabase(url: string): boolean {
  const u = new URL(url);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  return (
    local ||
    u.hostname.includes(ASE_DEV_REF) ||
    decodeURIComponent(u.username).includes(ASE_DEV_REF)
  );
}

function explain(out: ApproveOutcome): string {
  switch (out.kind) {
    case "approved":
      return "Approved. The worker issues the card next; the agent can carry on.";
    case "not_found":
      return "No such intent.";
    case "not_awaiting_approval":
      return `Nothing to approve: the intent is ${out.status}.`;
    case "not_an_approver":
      return "That user is not an owner or approver of this workspace.";
    case "no_mandate":
      return "The agent has no active mandate, so nothing can be approved.";
    case "mandate_changed":
      return "Not approved: the mandate changed after this was held. The agent must ask again.";
    case "agent_paused":
      return "Not approved: the agent is paused. Resume it first.";
    case "payee_unavailable":
      return "Not approved: the payee was removed or its bank details changed. The agent must ask again.";
    case "over_budget":
      return `Not approved: it would go over this period's budget (${out.remaining.minor} minor units left).`;
    case "price_changed":
      return `Not approved: the dollar price changed (${out.relock.kind}). Look again and approve again.`;
  }
}

const { intentId, by, note } = args(process.argv.slice(2));
const ownerUrl = process.env["DATABASE_URL"] ?? "";
const appUrl = process.env["APP_DATABASE_URL"] ?? "";
if (ownerUrl === "" || appUrl === "") die("Set DATABASE_URL and APP_DATABASE_URL in .env.");
if (!isDevDatabase(ownerUrl) || !isDevDatabase(appUrl)) {
  die("Refusing: approve runs only against a local database or the ase-dev project.");
}

const owner = postgres(ownerUrl, { max: 1, onnotice: () => undefined });
let workspaceId: string;
let approver: string;
try {
  const found = await owner<{ workspace_id: string }[]>`
    select workspace_id from public.spend_intents where id = ${intentId}`;
  const ws = found[0]?.workspace_id ?? die("No such intent.");
  workspaceId = ws;
  if (by !== null) {
    approver = by;
  } else {
    const members = await owner<{ user_id: string }[]>`
      select user_id from public.members
      where workspace_id = ${ws} and role in ('owner', 'approver') order by created_at`;
    if (members.length !== 1) {
      die(
        members.length === 0
          ? "This workspace has no owner. Run pnpm dev:seed again for a workspace with one."
          : "This workspace has several approvers; say who you are with --by <userId>.",
      );
    }
    approver = (members[0] as { user_id: string }).user_id;
  }
} finally {
  await owner.end();
}

const db = postgresDatabase(appUrl);
try {
  const store = postgresIntentStore(db);
  const rateText = process.env["MOCK_FX_NGN_PER_USD"] ?? "";
  const fx = mockFxProvider(rateText === "" ? {} : { rateMicro: parseNairaPerDollar(rateText) });
  const relock = relockFxQuote({
    store,
    clock: systemClock,
    fx,
    timer: systemTimer,
    onFxUnavailable: logFxUnavailable,
  });
  const approve = approveIntent({
    store,
    clock: systemClock,
    relock: (ws, id) => relock(ws, id),
  });
  const out = await approve(WorkspaceId(workspaceId), intentId, approver, note);
  console.log(explain(out));
  if (out.kind !== "approved") process.exitCode = 2;
} finally {
  await db.end();
}
