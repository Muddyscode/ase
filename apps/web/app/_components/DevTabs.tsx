"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { CopyButton } from "./CopyButton";

/**
 * What a developer really types (Unit 11, ADR 0012): Claude Desktop starts
 * the Àṣẹ MCP server over stdio, the agent calls request_spend, and this is
 * the text it gets back. The path and key are placeholders.
 */
const TABS = [
  {
    id: "config",
    name: "Config",
    code: `{
  "mcpServers": {
    "ase": {
      "command": "node",
      "args": ["C:\\\\ase\\\\apps\\\\mcp\\\\dist\\\\ase-mcp.js"],
      "env": {
        "ASE_API_URL": "http://localhost:3001",
        "ASE_AGENT_KEY": "ase_sk_..."
      }
    }
  }
}`,
  },
  {
    id: "call",
    name: "request_spend",
    code: `request_spend({
  requestRef: "vercel-pro-2026-12",
  rail: "card",
  amount: "20.00",
  currency: "USD",
  merchant: "vercel.com",
  task: "Pay the Vercel invoice for December",
  reason: "Vercel hosts our product"
})`,
  },
  {
    id: "answer",
    name: "Answer",
    code: `Intent 0b6f...: $20.00 card for vercel.com. Status: card_issued.
A single-use card ending 4821 is ready, for vercel.com only,
up to $20.00, until 2026-12-11T10:12:00.000Z.
Next: call pay_checkout with this intentId and the merchant's
order or invoice number. You never need the card number.`,
  },
] as const;

/** The developer view: the config, the call, and what the agent hears back. */
export function DevTabs() {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const tab = TABS[active] ?? TABS[0];

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (active + step + TABS.length) % TABS.length;
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="code">
      <div className="code-bar">
        <div className="tabs" role="tablist" aria-label="Ways to connect" onKeyDown={onKeyDown}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={i === active}
              aria-controls={`panel-${t.id}`}
              tabIndex={i === active ? 0 : -1}
              className="tab"
              onClick={() => setActive(i)}
            >
              {t.name}
            </button>
          ))}
          <span className="tab-indicator" style={{ transform: `translateX(${active * 100}%)` }} />
        </div>
        <CopyButton text={tab.code} />
      </div>
      <pre id={`panel-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`} key={tab.id}>
        <code>{tab.code}</code>
      </pre>
    </div>
  );
}
