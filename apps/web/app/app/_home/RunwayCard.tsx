import { accountApi, workspaceApi } from "../../_lib/member-api";
import { formatMinor } from "../../_lib/money";
import type { Role } from "./Home";
import { Quiet, Section } from "./Parts";
import { RunwayForm } from "./RunwayForm";
import { gaugeShare, monthsWords, paceWords, typedWords } from "./runway";

/**
 * Runway from a balance someone typed (unit 45). Àṣẹ can't read a bank
 * balance yet, so the newest typed figure in each currency stands in, with
 * who typed it and when. Developers don't see money, so they don't get it.
 */
export async function RunwayCard({
  workspaceId,
  role,
  index,
  title = "Runway",
}: {
  workspaceId: string;
  role: Role;
  index: number;
  /** A household calls it what it is: how long the money lasts. */
  title?: string;
}) {
  if (role === "developer") return null;
  const [balances, account] = await Promise.all([
    workspaceApi.balances(workspaceId),
    accountApi.get(),
  ]);
  if (!balances.ok) {
    return (
      <Section title={title} index={index}>
        <Quiet>{balances.message}</Quiet>
      </Section>
    );
  }
  const me = account.ok ? account.value.userId : "";
  const items = balances.value.items;

  return (
    <Section title={title} index={index}>
      {items.length === 0 ? (
        <Quiet>
          Type what is in the bank and Àṣẹ works out how many months it lasts at the pace you have
          been paying.
        </Quiet>
      ) : (
        <ul className="hm-runway-list">
          {items.map((item) => {
            const months = monthsWords(item.runway.months);
            const share = gaugeShare(item.runway.months);
            return (
              <li key={item.balance.currency} className="hm-runway">
                <svg
                  className="hm-runway-gauge"
                  viewBox="0 0 120 64"
                  role="img"
                  aria-label={months === null ? "No pace yet" : `Lasts ${months}`}
                >
                  <path className="hm-runway-track" d="M10 58a50 50 0 0 1 100 0" pathLength="100" />
                  <path
                    className="hm-runway-fill"
                    d="M10 58a50 50 0 0 1 100 0"
                    pathLength="100"
                    style={{ strokeDasharray: `${share * 100} 100` }}
                  />
                </svg>
                <div className="hm-runway-words">
                  <p className="hm-runway-figure">
                    {months === null ? (
                      <span className="hm-runway-none">No pace yet</span>
                    ) : (
                      <>
                        <span className="mono">{months}</span>{" "}
                        <span className="hm-runway-of">
                          of {item.balance.currency === "NGN" ? "naira" : "dollars"}
                        </span>
                      </>
                    )}
                  </p>
                  <p className="hm-runway-detail">
                    <span className="mono">
                      {formatMinor(BigInt(item.balance.minor), item.balance.currency)}
                    </span>{" "}
                    in the bank. {paceWords(item)}
                  </p>
                  <p
                    className={
                      item.stale ? "hm-runway-when hm-runway-when--stale" : "hm-runway-when"
                    }
                  >
                    {typedWords(item, me)}
                    {item.stale && ". It is over a month old, so type it again."}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <RunwayForm first={items.length === 0} />
    </Section>
  );
}
