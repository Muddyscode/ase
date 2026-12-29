"use client";

import { useEffect, useRef, useState } from "react";

/**
 * What connecting looks like from inside an MCP client: the person types one
 * line, the agent calls Àṣẹ, the mandate answers, the receipt comes back. The
 * tool names and the answer's wording are the real ones from apps/mcp; the
 * ids are shortened.
 */
const LINES: readonly { kind: "you" | "call" | "ase" | "agent"; text: string }[] = [
  { kind: "you", text: "Pay PHED ₦50,000 for the GRA branch" },
  { kind: "call", text: "list_payees()" },
  { kind: "ase", text: "- PHED GRA (id 7c1e…): bill to PHED ending 0412. Can be paid now." },
  {
    kind: "call",
    text: 'request_spend({ rail: "bill", amount: "50000.00", currency: "NGN", payeeId: "7c1e…" })',
  },
  { kind: "ase", text: "Intent 0b6f…: ₦50,000.00 bill to payee 7c1e…. Status: settled." },
  { kind: "call", text: 'get_receipt({ intentId: "0b6f…" })' },
  {
    kind: "agent",
    text: "Done. PHED is topped up for the GRA branch. The signed receipt is in your Receipts.",
  },
];

const TOOLS = [
  "request_spend",
  "get_intent_status",
  "pay_checkout",
  "list_payees",
  "check_budget",
  "get_receipt",
];

export function ConnectPanel() {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(LINES.length);
      return;
    }
    const io = new IntersectionObserver(([e]) => setInView(e?.isIntersecting ?? false), {
      threshold: 0.3,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView) return;
    const wait = shown === 0 ? 400 : shown >= LINES.length ? 5000 : 1100;
    const id = window.setTimeout(() => setShown(shown >= LINES.length ? 0 : shown + 1), wait);
    return () => window.clearTimeout(id);
  }, [inView, shown]);

  return (
    <div className="connect rise">
      <ol className="connect-steps">
        <li>
          <span className="mono connect-n">1</span>
          <div>
            <p className="connect-step-title">Get a sandbox</p>
            <p className="connect-step-copy">
              Sign up and set your limits. For the local server, make a key on the Developers page.
            </p>
          </div>
        </li>
        <li>
          <span className="mono connect-n">2</span>
          <div>
            <p className="connect-step-title">Add Àṣẹ to your MCP client</p>
            <p className="connect-step-copy">
              Add the hosted connector and sign in once, with no key to copy. Or run the local
              server in Claude Desktop or any MCP client with your key.
            </p>
          </div>
        </li>
        <li>
          <span className="mono connect-n">3</span>
          <div>
            <p className="connect-step-title">Ask in plain words</p>
            <p className="connect-step-copy">
              The agent asks the mandate, never your bank. Six tools, no card numbers.
            </p>
          </div>
        </li>
      </ol>

      <div
        className="term panel"
        ref={ref}
        aria-label="An example conversation with an agent connected to Àṣẹ"
      >
        <div className="term-bar" aria-hidden="true">
          <span />
          <span />
          <span />
          <p className="mono">MCP client · ase connected</p>
        </div>
        <ol className="term-body mono">
          {LINES.map((l, i) => (
            <li
              key={l.text}
              className={`term-line term-line--${l.kind}`}
              data-shown={i < shown ? "true" : "false"}
            >
              <span className="term-who">
                {l.kind === "you"
                  ? "you"
                  : l.kind === "agent"
                    ? "agent"
                    : l.kind === "call"
                      ? "→"
                      : "àṣẹ"}
              </span>
              <span>{l.text}</span>
            </li>
          ))}
        </ol>
        <ul className="term-tools mono" aria-label="Tools the agent can use">
          {TOOLS.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
