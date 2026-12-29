import type { Metadata } from "next";
import { CopyButton } from "../_components/CopyButton";
import { ThemeToggle } from "../_components/ThemeToggle";
import { Wordmark } from "../_components/Wordmark";
import "./docs.css";

export const metadata: Metadata = {
  title: "Docs",
  description: "Connect an AI agent to Àṣẹ over MCP or REST, and read every answer it can get.",
};

const REPO = "https://github.com/Muddyscode/ase";

/**
 * The developer docs (ADR 0014, 2.1). Everything here is what the code does
 * today: the MCP setup is ADR 0012's, the REST body is @ase/contracts', and
 * the statuses are INTENT_STATUSES. Planned things are named as planned.
 */

const BUILD = `git clone ${REPO}.git C:\\code\\ase
cd C:\\code\\ase
pnpm install
pnpm --filter @ase/mcp build`;

const DESKTOP = `{
  "mcpServers": {
    "ase": {
      "command": "node",
      "args": ["C:\\\\code\\\\ase\\\\apps\\\\mcp\\\\dist\\\\ase-mcp.js"],
      "env": {
        "ASE_API_URL": "https://ase-api.vercel.app",
        "ASE_AGENT_KEY": "ase_sk_..."
      }
    }
  }
}`;

const CLAUDE_CODE = `claude mcp add ase ^
  -e ASE_API_URL=https://ase-api.vercel.app ^
  -e ASE_AGENT_KEY=ase_sk_... ^
  -- node C:\\code\\ase\\apps\\mcp\\dist\\ase-mcp.js`;

const CALL = `request_spend({
  requestRef: "vercel-pro-2026-12",
  rail: "card",
  amount: "20.00",
  currency: "USD",
  merchant: "vercel.com",
  task: "Pay the Vercel invoice for December",
  reason: "Vercel hosts our product"
})`;

const REST = `curl -X POST https://ase-api.vercel.app/v1/intents ^
  -H "Authorization: Bearer ase_sk_..." ^
  -H "Idempotency-Key: vercel-pro-2026-12" ^
  -H "Content-Type: application/json" ^
  -d "{\\"rail\\":\\"card\\",\\"amount\\":{\\"minor\\":\\"2000\\",\\"currency\\":\\"USD\\"},\\"merchant\\":\\"vercel.com\\",\\"task\\":\\"Pay the Vercel invoice for December\\",\\"reason\\":\\"Vercel hosts our product\\"}"`;

const TOOLS = [
  [
    "request_spend",
    "Ask to spend under the mandate. Cards for dollar merchants, transfers and bills in naira to a saved payee.",
  ],
  ["get_intent_status", "Where a request stands now. Poll this while the status is still moving."],
  [
    "pay_checkout",
    "Pay the merchant's registered checkout with the approved single-use card. Àṣẹ sends the card itself; the agent never sees the number.",
  ],
  ["list_payees", "The payees an owner saved. Transfers and bills can only go to these."],
  ["check_budget", "What is left under the mandate this period."],
  ["get_receipt", "The signed, hash-chained receipt for a payment, checked before it is returned."],
] as const;

const STATUSES = [
  {
    name: "Still moving",
    hint: "Wait, then call get_intent_status again.",
    items: ["submitted", "evaluating", "approved", "funding", "sending", "confirming"],
  },
  {
    name: "Waiting on a person",
    hint: "Tell the person. Do not rephrase and retry.",
    items: ["awaiting_approval", "needs_attention"],
  },
  {
    name: "Ready to pay",
    hint: "A card intent: call pay_checkout.",
    items: ["card_issued"],
  },
  {
    name: "Finished, paid",
    hint: "Fetch the receipt.",
    items: ["settled"],
  },
  {
    name: "Finished, not paid",
    hint: "Final for this requestRef. Tell the person why.",
    items: ["blocked", "rejected", "expired", "failed", "voided"],
  },
] as const;

const RULES = [
  "There is no field for bank details. Money goes only to payees an owner saved.",
  "The reason check can only make a decision stricter. It never approves what the rules block, and a slow check means a person decides.",
  "Retries reuse the same requestRef and the same details. The same ref can never pay twice.",
  "Sandbox only: every card is a mock, every naira is sandbox naira, and no real money moves.",
];

function Code({ label, code }: { label: string; code: string }) {
  return (
    <div className="code">
      <div className="code-bar">
        <span className="docs-code-label">{label}</span>
        <CopyButton text={code} />
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const SECTIONS = [
  { id: "key", label: "Get a key" },
  { id: "mcp", label: "Connect over MCP" },
  { id: "rest", label: "Or call REST" },
  { id: "answers", label: "Read the answer" },
  { id: "rules", label: "Rules an agent cannot change" },
];

export default function DocsPage() {
  return (
    <>
      <header className="wrap nav">
        <a href="/" className="nav-home" aria-label="àṣẹ, home">
          <Wordmark />
        </a>
        <nav className="nav-links" aria-label="Docs sections">
          <a href="/docs">Docs</a>
          <a href={REPO}>Source</a>
        </nav>
        <ThemeToggle />
      </header>

      <main className="wrap docs">
        <aside className="docs-toc" aria-label="On this page">
          <p className="docs-eyebrow mono">Quickstart</p>
          <ol>
            {SECTIONS.map((s, i) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>
                  <span className="mono">{String(i + 1).padStart(2, "0")}</span> {s.label}
                </a>
              </li>
            ))}
          </ol>
        </aside>

        <article className="docs-body">
          <div className="stack">
            <h1>Give an agent the authority to spend.</h1>
            <p className="lede">
              An agent connects over MCP or REST, states its task and its reason, and gets a clear
              yes, no or wait, with the reason.
            </p>
          </div>

          <section id="key" className="docs-section">
            <h2>
              <span className="mono docs-num">01</span> Get a key
            </h2>
            <p>
              A key looks like <code>ase_sk_</code> followed by a 12-character prefix and a
              32-character secret. It is shown once. Àṣẹ keeps only its SHA-256, so a lost key means
              a new key.
            </p>
            <p className="docs-note">
              Make one on the Developers page once your sandbox is approved. Keep it out of git and
              out of chat.
            </p>
          </section>

          <section id="mcp" className="docs-section">
            <h2>
              <span className="mono docs-num">02</span> Connect over MCP
            </h2>
            <p>
              The quickest way needs no key: add <code>https://ase-api.vercel.app/mcp</code> as a
              custom connector in an app that supports remote MCP servers, sign in, and pick the
              limits.
            </p>
            <p>
              To run it on your own computer instead, the MCP server is one file you build once.
              Commands are for Windows cmd; on macOS or Linux, use <code>/</code> paths and{" "}
              <code>\</code> line breaks.
            </p>
            <Code label="Build it once" code={BUILD} />
            <p>
              Then point Claude Desktop at it, in <code>claude_desktop_config.json</code>, and
              restart Claude Desktop.
            </p>
            <Code label="Claude Desktop" code={DESKTOP} />
            <p>Or add it to Claude Code in one line.</p>
            <Code label="Claude Code" code={CLAUDE_CODE} />
            <p>Ask the agent to pay something. It calls:</p>
            <Code label="request_spend" code={CALL} />
          </section>

          <section id="rest" className="docs-section">
            <h2>
              <span className="mono docs-num">03</span> Or call REST
            </h2>
            <p>
              Amounts are whole minor units as a string: cents for USD, kobo for NGN. So $20.00 is{" "}
              <code>&quot;2000&quot;</code>. Every request needs an <code>Idempotency-Key</code>;
              the same key with the same body returns the same intent, and with a different body
              returns <code>422 idempotency_key_reused</code>.
            </p>
            <Code label="POST /v1/intents" code={REST} />
          </section>

          <section id="answers" className="docs-section">
            <h2>
              <span className="mono docs-num">04</span> Read the answer
            </h2>
            <p>Six tools, one job each.</p>
            <dl className="docs-tools">
              {TOOLS.map(([name, what]) => (
                <div key={name}>
                  <dt className="mono">{name}</dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
            <p>Every intent has one status. What the agent should do next depends on its group.</p>
            <div className="docs-statuses">
              {STATUSES.map((g) => (
                <div key={g.name} className="docs-status">
                  <h3>{g.name}</h3>
                  <p>{g.hint}</p>
                  <ul>
                    {g.items.map((s) => (
                      <li key={s} className="mono">
                        {s}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          <section id="rules" className="docs-section">
            <h2>
              <span className="mono docs-num">05</span> Rules an agent cannot change
            </h2>
            <ul className="docs-rules">
              {RULES.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p className="docs-meaning">
              Àṣẹ is Yoruba for authority, and for the power to make things happen. The agent asks;
              the mandate answers.
            </p>
          </section>
        </article>
      </main>
    </>
  );
}
