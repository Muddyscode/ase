import { redirect } from "next/navigation";
import { WebhookIcon } from "../../../_components/Icons";
import { currentWorkspace, developerApi } from "../../../_lib/member-api";
import { formatWhen } from "../../../_lib/wire";
import { Problem } from "../../_components/Problem";
import { DevNav } from "../DevNav";
import {
  day,
  DELIVERY_WORDS,
  DISABLED_WORDS,
  EVENT_ORDER,
  EVENT_WORDS,
  managesWebhooks,
  seesKeys,
} from "../words";
import { TurnOff } from "./TurnOff";
import { WebhookForm } from "./WebhookForm";
import "../../_components/manage.css";
import "../developers.css";

export const metadata = { title: "Webhooks · àṣẹ", robots: { index: false, follow: false } };

const VERIFY = `// Node: check the Ase-Signature header before you trust the body.
import { createHmac, timingSafeEqual } from "node:crypto";

function fromAse(body, header, secret) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const sent = Number(parts.t);
  if (Math.abs(Date.now() / 1000 - sent) > 300) return false; // older than 5 minutes
  const want = createHmac("sha256", secret).update(\`\${parts.t}.\${body}\`).digest();
  const got = Buffer.from(parts.v1 ?? "", "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}`;

/**
 * Screen 54: the addresses àṣẹ calls when a payment changes, what each was
 * told lately, and how to check a call is really from àṣẹ. Owners, or
 * developers in a sandbox workspace; the API checks again.
 */
export default async function WebhooksPage() {
  const current = await currentWorkspace();
  if (current === null) redirect("/app");
  const { workspace, role } = current;
  if (!seesKeys(role)) redirect("/app/developers");
  if (!managesWebhooks(role, workspace.mode)) {
    return (
      <div className="mg">
        <header className="mg-head">
          <h1 className="dash-title">Webhooks</h1>
        </header>
        <DevNav active="webhooks" webhooks={false} />
        <div className="mg-empty">
          <p>In a live workspace, only owners change webhooks.</p>
        </div>
      </div>
    );
  }

  const hooks = await developerApi.webhooks(workspace.id);
  if (!hooks.ok) return <Problem result={hooks} />;
  const items = hooks.value.items;
  const deliveries = await Promise.all(
    items.map((h) => developerApi.deliveries(workspace.id, h.id)),
  );

  return (
    <div className="mg">
      <header className="mg-head">
        <h1 className="dash-title">Webhooks</h1>
        <p className="lede muted">
          àṣẹ calls your server when a payment changes, and keeps trying for nearly two days if it
          doesn&apos;t answer.
        </p>
      </header>
      <DevNav active="webhooks" webhooks />

      <section className="mg-section" aria-labelledby="addresses">
        <h2 id="addresses" className="mg-panel-title">
          Addresses
        </h2>
        {items.length === 0 ? (
          <div className="mg-empty">
            <span className="mg-empty-icon" aria-hidden="true">
              <WebhookIcon />
            </span>
            <p>No addresses yet. Add one below.</p>
          </div>
        ) : (
          <ul className="mg-list">
            {items.map((h, i) => {
              const d = deliveries[i];
              const off = h.disabledAt !== null;
              const events =
                h.events.length === EVENT_ORDER.length
                  ? "Every change"
                  : h.events.map((e) => EVENT_WORDS[e]).join(", ");
              return (
                <li key={h.id} className="mg-card">
                  <div className="mg-card-main">
                    <span className="mg-avatar" aria-hidden="true">
                      <WebhookIcon />
                    </span>
                    <div className="mg-card-words">
                      <p className="mg-card-title mono dv-url">{h.url}</p>
                      <p className="muted">
                        {events} · added {day(h.createdAt)}
                      </p>
                      {off && h.disabledReason !== null && (
                        <p className="muted">
                          {DISABLED_WORDS[h.disabledReason]} on {day(h.disabledAt!)}.
                        </p>
                      )}
                    </div>
                    <span className={`mg-chip ${off ? "mg-chip--blocked" : "mg-chip--paid"}`}>
                      <span className="mg-chip-dot" aria-hidden="true" />
                      {off ? "Off" : "On"}
                    </span>
                  </div>
                  {d?.ok === true && d.value.items.length > 0 && (
                    <details className="dv-deliveries">
                      <summary>Last {d.value.items.length} calls</summary>
                      <ul>
                        {d.value.items.map((x) => (
                          <li key={x.id}>
                            <span className={`mg-chip ${DELIVERY_WORDS[x.state].chip}`}>
                              <span className="mg-chip-dot" aria-hidden="true" />
                              {DELIVERY_WORDS[x.state].words}
                            </span>
                            <span>{EVENT_WORDS[x.event]}</span>
                            <span className="muted">
                              {formatWhen(x.deliveredAt ?? x.createdAt)}
                              {x.lastStatus !== null ? ` · answered ${x.lastStatus}` : ""}
                              {x.state === "pending" && x.nextAttemptAt !== null
                                ? ` · next try ${formatWhen(x.nextAttemptAt)}`
                                : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {d?.ok === true && d.value.items.length === 0 && (
                    <p className="muted">No calls yet.</p>
                  )}
                  {!off && <TurnOff id={h.id} url={h.url} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="mg-panel" aria-labelledby="add">
        <h2 id="add" className="mg-panel-title">
          Add an address
        </h2>
        <WebhookForm />
      </section>

      <section className="mg-section" aria-labelledby="check">
        <h2 id="check" className="mg-panel-title">
          Check a call is from àṣẹ
        </h2>
        <p className="muted dv-lede">
          Each call is a POST whose JSON body says which payment changed and what it is now. Its{" "}
          <code className="mono">Ase-Signature</code> header holds the time and an HMAC-SHA256 of
          the time and the body, made with the address&apos;s signing secret.{" "}
          <code className="mono">Ase-Delivery</code> names the call, so you can skip one you have
          already handled. Answer with any 2xx; anything else is tried again after 1 minute, 5
          minutes, 30 minutes, then 2, 6, 12 and 24 hours.
        </p>
        <pre className="dv-pre">
          <code className="mono">{VERIFY}</code>
        </pre>
      </section>
    </div>
  );
}
