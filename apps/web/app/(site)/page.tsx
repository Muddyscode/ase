import { BuiltFor } from "../_components/BuiltFor";
import { Button } from "../_components/Button";
import { ConnectPanel } from "../_components/ConnectPanel";
import { DotGlobe } from "../_components/DotGlobe";
import { Footer } from "../_components/Footer";
import { NightTimeline } from "../_components/NightTimeline";
import { PhotoBand, THIRD_MAINLAND_BRIDGE } from "../_components/PhotoBand";
import { ReceiptNotification } from "../_components/ReceiptNotification";
import { ScenarioPlayer } from "../_components/ScenarioPlayer";
import { ScrollCue } from "../_components/ScrollCue";
import { SiteHeader } from "../_components/SiteHeader";
import { RailsLine } from "../_components/RailsLine";

export default function Home() {
  return (
    <>
      <SiteHeader />

      <main id="top">
        <section className="hero">
          <div className="hero-sky" aria-hidden="true" />
          <div className="wrap stack stack--center hero-copy">
            <p className="caption hero-caption">Sandbox open. Mock money only.</p>
            <h1>Give it the authority. Go to bed.</h1>
            <p className="lede">
              Àṣẹ is an agent that pays your business&rsquo;s bills inside a mandate you set, and
              wakes you only when it should.
            </p>
            <div className="actions">
              <Button href="/sign-up">Get sandbox access</Button>
              <Button href="/product" variant="secondary">
                See the product
              </Button>
            </div>
          </div>
          <DotGlobe />
          <ScrollCue />
        </section>

        <section className="section" id="night" aria-labelledby="night-title">
          <div className="wrap stack rise">
            <h2 id="night-title">Bills don&rsquo;t wait for morning.</h2>
            <p className="lede">
              A restaurant in Port Harcourt, one night. The meter runs low, the diesel supplier
              calls, and the owner is asleep.
            </p>
          </div>
          <div className="wrap">
            <NightTimeline />
          </div>
        </section>

        <section className="section" id="how" aria-labelledby="how-title">
          <div className="wrap stack rise">
            <h2 id="how-title">How Nigerian businesses actually pay.</h2>
            <p className="lede">
              Four businesses, one night each. Most payments go through on their own, some wait for
              a tap, and a few are stopped by the rules you wrote.
            </p>
          </div>
          <div className="wrap">
            <ScenarioPlayer />
          </div>
        </section>

        <section className="section" id="receipts" aria-labelledby="receipts-title">
          <div className="wrap receipts-grid">
            <div className="stack rise">
              <h2 id="receipts-title">Every payment explains itself.</h2>
              <p className="lede">
                A notification when it happens. Open it and the receipt shows who asked, why, which
                rail carried it, and the eight checks it passed before the seal closed.
              </p>
              <RailsLine />
            </div>
            <ReceiptNotification />
          </div>
        </section>

        <PhotoBand photo={THIRD_MAINLAND_BRIDGE} />

        <section className="section" id="connect" aria-labelledby="connect-title">
          <div className="wrap stack rise">
            <h2 id="connect-title">Connect the agent you already use.</h2>
            <p className="lede">
              Àṣẹ speaks MCP. Your agent asks the mandate in plain words and gets a clear yes, no or
              wait, with the reason.
            </p>
          </div>
          <div className="wrap">
            <ConnectPanel />
          </div>
        </section>

        <section className="section" id="built-for" aria-labelledby="built-title">
          <div className="wrap stack rise">
            <h2 id="built-title">Built for the way you run things.</h2>
            <p className="lede">
              Choose your business and what you pay for. This is where a mandate would start.
            </p>
          </div>
          <div className="wrap">
            <BuiltFor />
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}
