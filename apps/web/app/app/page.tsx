import { redirect } from "next/navigation";
import { accountApi, memberApi } from "../_lib/member-api";
import { Inbox } from "./_components/Inbox";
import { Poll } from "./_components/Poll";
import { Problem } from "./_components/Problem";

/** The inbox: everything an agent asked for that is waiting on a person. */
export default async function InboxPage() {
  if (await operatorWithoutWorkspace()) redirect("/app/admin");
  if (await firstVisitAfterApproval()) redirect("/app/developers");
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
 * An operator who has not asked for a sandbox of their own has no inbox, so
 * their home is the admin console. The layout already let them in.
 */
async function operatorWithoutWorkspace(): Promise<boolean> {
  const account = await accountApi.get();
  return account.ok && account.value.membership === null && account.value.operator;
}

/**
 * ADR 0015, rule 10: an approved person's first stop is the Developers page,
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
