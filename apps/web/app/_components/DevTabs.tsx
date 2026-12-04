"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { CopyButton } from "./CopyButton";

const TABS = [
  {
    id: "mcp",
    name: "MCP",
    code: `{
  "mcpServers": {
    "ase": {
      "url": "https://ase-api.vercel.app/mcp",
      "headers": { "Authorization": "Bearer \${ASE_AGENT_KEY}" }
    }
  }
}

request_spend({
  amount: "50.00",
  currency: "USD",
  merchant: "openai.com",
  task: "Top up API credits before the night batch."
})`,
  },
  {
    id: "rest",
    name: "REST",
    code: `curl https://ase-api.vercel.app/v1/intents \\
  -H "Authorization: Bearer $ASE_AGENT_KEY" \\
  -H "Idempotency-Key: 6f1c2b4e-batch-0412" \\
  -d '{
    "amount": "50.00",
    "currency": "USD",
    "merchant": "openai.com",
    "task": "Top up API credits before the night batch."
  }'`,
  },
  {
    id: "response",
    name: "Response",
    code: `{
  "decision": "approve",
  "checks": { "passed": 8, "of": 8 },
  "card": {
    "last4": "4821",
    "locked_to": "openai.com",
    "limit": "50.00 USD",
    "expires_in": "10m"
  },
  "fx": { "rate": "1538.40", "naira": "76920.00" },
  "receipt": "rcp_0412"
}`,
  },
] as const;

/** The developer view: the same request as an MCP tool, a REST call, and the answer. */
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
