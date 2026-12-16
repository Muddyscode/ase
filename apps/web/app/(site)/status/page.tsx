import type { Metadata } from "next";
import { Block, InnerPage } from "../../_components/InnerPage";
import { readConfig } from "../../_lib/settings";

export const metadata: Metadata = { title: "Status", description: "Is the Àṣẹ sandbox up?" };
export const dynamic = "force-dynamic";

/** Asks the API's /health right now, on the server, with no cache. */
async function apiIsUp(): Promise<boolean | null> {
  const config = readConfig();
  if (config === null) return null;
  try {
    const r = await fetch(`${config.apiUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return false;
    const body = (await r.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

export default async function StatusPage() {
  const up = await apiIsUp();
  const outcome = up === true ? "up" : up === false ? "down" : "unknown";
  const words = {
    up: "The sandbox API is up.",
    down: "The sandbox API is not answering right now.",
    unknown: "This site is not connected to an API yet.",
  }[outcome];
  return (
    <InnerPage
      path="/status"
      title="System status"
      lede="Checked live when you load this page."
      close={false}
    >
      <section className="section section--tight">
        <div className="wrap">
          <p className={`status-line status-line--${outcome}`} role="status">
            <span className="status-mark" aria-hidden="true" />
            {words}
          </p>
          <p className="caption">Checked at {new Date().toISOString().slice(11, 16)} UTC.</p>
        </div>
      </section>
      <Block title="What this covers">
        <p>The API that agents and the dashboard talk to. The sandbox moves no real money.</p>
      </Block>
    </InnerPage>
  );
}
