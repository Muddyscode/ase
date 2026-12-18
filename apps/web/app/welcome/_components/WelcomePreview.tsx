import { Seal } from "../../_components/Seal";
import { AUDIENCES, naira, ruleSentence } from "../_lib/copy";
import { STEP_ORDER, isList, stepsFor, type Answers, type FlowState } from "../_lib/flow";

/**
 * The right half of screens 39 to 45: the workspace taking shape as the
 * person answers. Always on indigo, like the sign-in art panel. It only
 * reads the answers; nothing here can change them.
 */
export function WelcomePreview({ state }: { state: FlowState }) {
  const step = state.audience === null ? "who" : (stepsFor(state.audience)[state.at]?.id ?? "who");
  return (
    <aside className="wl-art" aria-label="Your workspace so far" data-scene={step}>
      <div className="wl-art-inner" key={step}>
        {step === "who" && <Who state={state} />}
        {step === "about" && <About state={state} />}
        {step === "payFor" && <PayFor state={state} />}
        {step === "power" && <Power state={state} />}
        {step === "approves" && <Approves state={state} />}
      </div>
      <ol className="wl-art-dots" aria-hidden="true">
        {STEP_ORDER.map((id) => (
          <li key={id} data-on={id === step} />
        ))}
      </ol>
    </aside>
  );
}

function label(state: FlowState, key: string, value: string): string {
  if (state.audience === null) return value;
  for (const s of stepsFor(state.audience)) {
    for (const q of s.questions) {
      if (q.key === key && (q.kind === "one" || q.kind === "many")) {
        return q.choices.find((c) => c.value === value)?.label ?? value;
      }
    }
  }
  return value;
}

function text(a: Answers, key: string): string | null {
  const v = a[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function workspaceName(state: FlowState): string | null {
  const a = state.answers;
  return text(a, "companyName") ?? text(a, "businessName") ?? text(a, "handle");
}

function initials(s: string): string {
  const parts = s
    .replace(/@.*$/, "")
    .split(/[\s._-]+/)
    .filter((p) => p !== "");
  return (
    parts
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

function Who({ state }: { state: FlowState }) {
  const picked = AUDIENCES.find((a) => a.value === state.audience);
  return (
    <div className="wl-scene wl-scene--who">
      <Seal closed={picked !== undefined} className="wl-art-seal" />
      <p className="wl-art-kicker">{picked === undefined ? "Àṣẹ works for" : "Working for"}</p>
      <p className="wl-art-title">{picked?.label ?? "You"}</p>
      <ul className="wl-art-audiences">
        {AUDIENCES.map((a, i) => (
          <li
            key={a.value}
            data-on={a.value === state.audience}
            style={{ "--i": i } as React.CSSProperties}
          >
            {a.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

function About({ state }: { state: FlowState }) {
  const name = workspaceName(state);
  const a = state.answers;
  const facts = ["stage", "teamSize", "industry", "payers", "suppliers", "spendBand"]
    .map((k) => {
      const v = a[k];
      if (typeof v !== "string" || v === "") return null;
      return k === "industry" ? v : label(state, k, v);
    })
    .filter((v): v is string => v !== null)
    .slice(0, 3);
  return (
    <div className="wl-scene wl-scene--about">
      <div className="wl-card">
        <span className="wl-card-mark" data-empty={name === null}>
          {name === null ? "" : initials(name)}
        </span>
        <div>
          <p className="wl-card-name">{name ?? "Your workspace"}</p>
          <p className="wl-card-sub">
            {facts.length > 0 ? facts.join(" · ") : "The details fill in as you type"}
          </p>
        </div>
      </div>
      <div className="wl-card-lines" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

function PayFor({ state }: { state: FlowState }) {
  const a = state.answers;
  const cats = isList(a["categories"]) ? a["categories"] : [];
  const payees = isList(a["firstPayees"]) ? a["firstPayees"] : [];
  return (
    <div className="wl-scene wl-scene--payfor">
      <p className="wl-art-kicker">Àṣẹ will pay</p>
      <ul className="wl-art-chips">
        {cats.length === 0 && <li data-empty="true">Pick what it pays for</li>}
        {cats.map((c, i) => (
          <li key={c} style={{ "--i": i } as React.CSSProperties}>
            {label(state, "categories", c)}
          </li>
        ))}
      </ul>
      <ul className="wl-art-payees">
        {payees.slice(0, 5).map((p, i) => (
          <li key={p} style={{ "--i": i } as React.CSSProperties}>
            <span className="wl-avatar">{initials(p)}</span>
            <span>{p}</span>
          </li>
        ))}
        {payees.length > 5 && <li className="wl-art-more">and {payees.length - 5} more</li>}
      </ul>
    </div>
  );
}

/** Where the dial needle sits: ₦1,000 near the start, ₦10m near the end. */
function dialShare(kobo: unknown): number {
  if (typeof kobo !== "string" || !/^\d{3,14}$/.test(kobo)) return 0;
  const n = Number(kobo.slice(0, -2));
  if (n <= 0) return 0;
  return Math.min(1, Math.max(0.04, (Math.log10(n) - 3) / 4));
}

function Power({ state }: { state: FlowState }) {
  const a = state.answers;
  const mode = typeof a["powerMode"] === "string" ? a["powerMode"] : null;
  const share = mode === "ask_every_time" ? 0 : dialShare(a["perPaymentCap"]);
  const cap = naira(a["perPaymentCap"]);
  const sentence = state.audience === null ? null : ruleSentence(state.audience, a);
  // Three quarters of a circle, from bottom left to bottom right.
  const arc = 0.75;
  return (
    <div className="wl-scene wl-scene--power">
      <div className="wl-dial" style={{ "--share": share * arc } as React.CSSProperties}>
        <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
          <circle className="wl-dial-track" cx="60" cy="60" r="50" pathLength={1} />
          <circle className="wl-dial-fill" cx="60" cy="60" r="50" pathLength={1} />
        </svg>
        <div className="wl-dial-value">
          <span className="wl-dial-amount">{mode === "ask_every_time" ? "₦0" : (cap ?? "₦—")}</span>
          <span className="wl-dial-caption">
            {mode === "ask_every_time" ? "on its own" : "a payment on its own"}
          </span>
        </div>
      </div>
      <p className="wl-art-rule" aria-live="polite">
        {sentence ?? "Pick how much Àṣẹ may do on its own."}
      </p>
    </div>
  );
}

function Approves({ state }: { state: FlowState }) {
  const a = state.answers;
  const people = isList(a["approverEmails"]) ? a["approverEmails"] : [];
  const above = naira(a["approveAbove"]);
  const two = a["twoPeopleAbove"] === true;
  return (
    <div className="wl-scene wl-scene--approves">
      <div className="wl-ring">
        <Seal closed={people.length > 0} className="wl-ring-seal" hairline />
        <span className="wl-ring-you" style={{ "--a": "-90deg" } as React.CSSProperties}>
          You
        </span>
        {people.slice(0, 6).map((p, i, all) => (
          <span
            key={p}
            className="wl-avatar wl-ring-person"
            title={p}
            style={
              {
                "--a": `${-90 + ((i + 1) * 360) / (all.length + 1)}deg`,
                "--i": i,
              } as React.CSSProperties
            }
          >
            {initials(p)}
          </span>
        ))}
      </div>
      <p className="wl-art-rule">
        {people.length === 0
          ? "Only you approve, until you add someone."
          : above === null
            ? `You and ${people.length === 1 ? "one other person" : `${people.length} others`} approve payments.`
            : `Above ${above}, ${two ? "two people approve" : "someone you trust approves"}.`}
      </p>
    </div>
  );
}
