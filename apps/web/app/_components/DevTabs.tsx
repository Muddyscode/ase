"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { CopyButton } from "./CopyButton";

/**
 * What a developer really types (Unit 11, ADR 0012): Claude Desktop starts
 * the Àṣẹ MCP server over stdio, the agent pays a saved biller with
 * request_spend, and this is the text it gets back (apps/mcp describeIntent).
 * The path, key and ids are placeholders.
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
  requestRef: "phed-gra-2026-12-16",
  rail: "bill",
  amount: "50000.00",
  currency: "NGN",
  payeeId: "<id from list_payees>",
  task: "Top up the PHED meter for the GRA branch",
  reason: "The meter is at 20 units and the kitchen runs all night"
})`,
  },
  {
    id: "answer",
    name: "Answer",
    code: `Intent 0b6f...: ₦50,000.00 bill to payee 7c1e.... Status: settled.
Paid and settled. get_receipt returns the signed receipt.`,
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
