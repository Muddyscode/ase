import Link from "next/link";
import { redirect } from "next/navigation";
import { accountApi, currentWorkspace, memberApi } from "../_lib/member-api";
import { Home } from "./_home/Home";
import { Inbox } from "./_components/Inbox";
import { Poll } from "./_components/Poll";
import { Problem } from "./_components/Problem";

/**
 * A set-up workspace gets its home (screens 46 to 48); any other still gets
 * the inbox: everything an agent asked for that is waiting on a person.
 */
export default async function InboxPage() {
  if (await operatorWithoutWorkspace()) return <OperatorHome />;
  if (await ownerBeforeSetup()) redirect("/welcome");
  if (await firstVisitAfterApproval()) redirect("/app/developers");
  const home = await setUpWorkspace();
  if (home !== null) {
    // Developers can't read payments; their home is their keys.
    if (home.role === "developer") redirect("/app/developers");
    return <Home workspace={home.workspace} role={home.role} />;
  }
  const result = await memberApi.inbox();
  if (!result.ok) return <Problem result={result} />;
  const { items } = result.value;
  // Rendered on the server, so the countdowns match what the server saw.
  const nowMs = Date.now();

  return (
    <>
      <Poll />
      <h1 className="dash-title">
        {items.length === 0
          ? "Nothing is waiting for you."
          : `${items.length} ${items.length === 1 ? "request is" : "requests are"} waiting for you.`}
      </h1>
      {/* Always mounted, so a card being sealed is not cut off when the list empties. */}
      <Inbox items={items} nowMs={nowMs} />
    </>
  );
}

/**
 * An operator with no sandbox of their own has no inbox. Log in still lands
 * here (decision 1 of the redesign: Admin is a menu link, never a landing),
 * and this says where to go next. The layout already let them in.
 */
function OperatorHome() {
  return (
    <section className="operator-home">
      <h1 className="dash-title">You are signed in as an operator.</h1>
      <p className="operator-home-copy">
        You have no sandbox of your own yet, so there is no inbox to show. The admin console is
        where you approve sandbox requests, set limits and pause the sandbox.
      </p>
      <div className="operator-home-actions">
        <Link href="/app/admin" className="button button--primary">
          <span className="button-label">
            <span>Open the admin console</span>
            <span aria-hidden="true">Open the admin console</span>
          </span>
        </Link>
        <Link href="/access" className="button button--secondary">
          <span className="button-label">
            <span>Ask for a sandbox of your own</span>
            <span aria-hidden="true">Ask for a sandbox of your own</span>
          </span>
        </Link>
      </div>
    </section>
  );
}

/**
 * An owner who hasn't finished setup does that first (screens 19 and 39 to
 * 45): it is where the agent's limits come from.
 */
async function ownerBeforeSetup(): Promise<boolean> {
  const current = await currentWorkspace();
  return current?.role === "owner" && current.workspace.onboardedAt === null;
}

/** The person's workspace, when onboarding is finished; null keeps the inbox. */
async function setUpWorkspace() {
  const current = await currentWorkspace();
  if (current === null) return null;
  const w = current.workspace;
  return w.audience !== null && w.onboardedAt !== null ? current : null;
}

async function operatorWithoutWorkspace(): Promise<boolean> {
  const account = await accountApi.get();
  return account.ok && account.value.membership === null && account.value.operator;
}

/**
 * ADR 0015, rule 10: once set up, an approved person goes to the Developers page,
 * to make their key. Approval makes the sandbox's agent with a key nobody
 * has seen, so "no key made since approval" means they have not been there.
 */
async function firstVisitAfterApproval(): Promise<boolean> {
  const account = await accountApi.get();
  if (!account.ok) return false;
  const { membership, request } = account.value;
  if (membership?.role !== "owner" || request?.status !== "approved") return false;
  if (request.decidedAt === null) return false;
  const agents = await memberApi.agents();
  if (!agents.ok) return false;
  const approvedAt = Date.parse(request.decidedAt);
  return agents.value.items.every((a) => Date.parse(a.keyCreatedAt) <= approvedAt + 60_000);
}
