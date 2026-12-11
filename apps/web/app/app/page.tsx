import { memberApi } from "../_lib/member-api";
import { Inbox } from "./_components/Inbox";
import { Poll } from "./_components/Poll";
import { Problem } from "./_components/Problem";

/** The inbox: everything an agent asked for that is waiting on a person. */
export default async function InboxPage() {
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
