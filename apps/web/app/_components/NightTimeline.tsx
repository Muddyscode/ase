import { NIGHT_WITH, NIGHT_WITHOUT, OUTCOME_LABEL, type NightEvent } from "../_lib/stories";
import { StatusGlyph } from "./StatusGlyph";

const HOURS = ["9 pm", "11 pm", "1 am", "3 am", "5 am", "7 am"];

function Track({
  title,
  events,
  failing,
}: {
  title: string;
  events: readonly NightEvent[];
  failing: boolean;
}) {
  return (
    <div className={`night-track${failing ? " night-track--fail" : ""}`}>
      <p className="night-track-title">{title}</p>
      <div className="night-line" aria-hidden="true">
        {failing && (
          <>
            <span className="night-fail-run" />
            <span className="night-fail" style={{ left: "52%" }} />
          </>
        )}
      </div>
      <ol className="night-events">
        {events.map((e, i) => (
          <li
            key={e.at}
            className={`night-event night-event--${e.outcome}`}
            style={{ left: `${e.t * 100}%`, ["--i" as string]: i }}
          >
            <span className="night-dot" aria-hidden="true" />
            <span className="mono night-at">{e.at}</span>
            <span className="night-what">
              <StatusGlyph outcome={e.outcome} />
              <span className="visually-hidden">
                {failing ? (e.outcome === "blocked" ? "Lost" : "Missed") : OUTCOME_LABEL[e.outcome]}
                :{" "}
              </span>
              {e.title}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The same night twice, 9 pm to 7 am: first with a phone that is asleep and
 * the power going at 2:14 am (the clay-red line), then with a mandate. No
 * card imagery: these are naira bills and suppliers.
 */
export function NightTimeline() {
  return (
    <div className="night rise">
      <div className="night-hours mono" aria-hidden="true">
        {HOURS.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      <Track title="Last night, without Àṣẹ" events={NIGHT_WITHOUT} failing />
      <Track title="Tonight, with a mandate" events={NIGHT_WITH} failing={false} />
    </div>
  );
}
