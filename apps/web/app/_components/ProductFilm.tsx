"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BillIcon, CardIcon, CheckIcon, TransferIcon } from "./Icons";
import { Seal } from "./Seal";

/** Delay before an element plays, in seconds from the start of its scene. */
const at = (s: number, extra?: Record<string, string>) =>
  ({ "--d": `${s}s`, ...extra }) as CSSProperties;

/** Corner marks around a floating panel, like a selection on a canvas. */
function Brackets() {
  return (
    <>
      <i className="bracket bracket--tl" aria-hidden="true" />
      <i className="bracket bracket--tr" aria-hidden="true" />
      <i className="bracket bracket--bl" aria-hidden="true" />
      <i className="bracket bracket--br" aria-hidden="true" />
    </>
  );
}

/**
 * A pointer that glides in from (x, y) to the middle of whatever holds it,
 * then presses. Living inside its target means it lands on it at any width.
 */
function Cursor({ d, x, y }: { d: number; x: number; y: number }) {
  return (
    <span
      className="cursor"
      style={at(d, { "--cx": `${x}px`, "--cy": `${y}px` })}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width="22" height="22">
        <path
          d="M5 3l14 8.2-6.1 1.3 3.4 6.6-2.6 1.3-3.4-6.6L5.6 18z"
          fill="currentColor"
          stroke="var(--bg)"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
      <i className="cursor-ripple" />
    </span>
  );
}

function Float({ d, className, k, v }: { d: number; className: string; k: string; v: ReactNode }) {
  return (
    <div className={`float fx fx--pop ${className}`} style={at(d)}>
      <Brackets />
      <span className="float-k">{k}</span>
      <span className="float-v">{v}</span>
    </div>
  );
}

function MandateScene() {
  return (
    <div className="scene scene-mandate">
      <div className="paper m-card fx fx--pop" style={at(0)}>
        <div className="mandate-head">
          <span className="mandate-agent">Growth agent</span>
          <span className="tag">Adaeze&rsquo;s Kitchen, Lagos</span>
        </div>
        <p className="mandate-line fx" style={at(0.5)}>
          May spend on
        </p>
        <div className="mandate-chips">
          {["Meta Ads", "Google Ads", "TikTok Ads"].map((c, i) => (
            <span key={c} className="tag tag--ink fx fx--pop" style={at(0.9 + i * 0.25)}>
              {c}
            </span>
          ))}
        </div>
        <dl className="mandate-rows">
          <div className="fx" style={at(1.8)}>
            <dt>Budget</dt>
            <dd className="mono">$400 a month</dd>
          </div>
          <div className="fx" style={at(2.2)}>
            <dt>Ask me above</dt>
            <dd className="mono">$100</dd>
          </div>
          <div className="fx" style={at(2.6)}>
            <dt>Hours</dt>
            <dd>7am to 11pm, Lagos time</dd>
          </div>
        </dl>
        <div className="mandate-foot">
          <span className="fake-button press" style={at(4.35)}>
            Grant authority
            <Cursor d={3.4} x={150} y={110} />
          </span>
          <span className="m-granted fx fx--stamp" style={at(4.7)}>
            <Seal closed className="granted-seal" />
            Àṣẹ granted.
          </span>
        </div>
      </div>
      <Float d={3} className="float--tl" k="Policy compiled" v="6 rules, version 1" />
      <Float
        d={5.4}
        className="float--br"
        k="Agent key scoped"
        v={<span className="mono">ads:spend, 3 merchants</span>}
      />
    </div>
  );
}

const CHECKS = [
  "Meta Ads is on the mandate",
  "Inside $400 this month ($212 used)",
  "Below the $100 ask line",
  "Inside 7am to 11pm",
  "Not a repeat of an earlier payment",
  "Merchant identity verified",
  "Agent key valid and in scope",
  "Wallet covers ₦130,764",
];

function AskScene() {
  return (
    <div className="scene scene-ask">
      <div className="panel code-card fx fx--pop" style={at(0)}>
        <div className="code-head">
          <i />
          <i />
          <i />
          <span className="mono">growth-agent</span>
        </div>
        <pre className="mono film-code">
          {[
            ["ase.pay({", 0.3],
            ['  payee: "Meta Ads",', 0.6],
            ['  amount: "85.00 USD",', 0.9],
            ['  task: "Boost the Detty December', 1.2],
            ['         jollof promo",', 1.45],
            ["})", 1.7],
          ].map(([line, d]) => (
            <span key={line as string} className="code-line fx--type" style={at(d as number)}>
              {line}
            </span>
          ))}
        </pre>
      </div>
      <div className="panel checks fx fx--pop" style={at(1.9)}>
        <p className="checks-title">
          Checks <span className="mono">8 of 8 · 212 ms</span>
        </p>
        <ul>
          {CHECKS.map((c, i) => (
            <li key={c} className="check fx" style={at(2.3 + i * 0.3)}>
              <span className="check-mark">
                <CheckIcon />
              </span>
              {c}
            </li>
          ))}
        </ul>
      </div>
      <Float
        d={5}
        className="float--fx"
        k="Rate locked for 60 seconds"
        v={<span className="mono">$85.00 × ₦1,538.40 = ₦130,764.00</span>}
      />
      <div className="verdict fx fx--stamp" style={at(5.8)}>
        <Seal closed className="verdict-seal" />
        Approved by the mandate
      </div>
    </div>
  );
}

function ApproveScene() {
  return (
    <div className="scene scene-approve">
      <div className="phone fx fx--rise" style={at(0)}>
        <div className="phone-bar">
          <span className="mono">07:41</span>
          <i className="phone-notch" />
        </div>
        <div className="phone-notif fx fx--drop" style={at(0.5)}>
          <span className="phone-app">àṣẹ</span>
          <span>
            <b>Supply agent wants to pay ₦1,850,000</b>
            <span className="phone-sub">Musa Grains Ltd, Kano</span>
          </span>
        </div>
        <div className="phone-card fx" style={at(1.3)}>
          <span className="phone-k">Waiting for you</span>
          <span className="phone-amount mono">₦1,850,000.00</span>
          <span className="phone-payee">Musa Grains Ltd, Kano</span>
          <span className="phone-task">40 bags of rice, 50 kg each, for Christmas week.</span>
          <span className="phone-why">Above your ₦1,000,000 limit, so it asked first.</span>
          <span className="phone-actions">
            <span className="phone-btn">Decline</span>
            <span className="phone-btn phone-btn--yes press" style={at(4.95)}>
              Approve
              <Cursor d={4} x={-70} y={120} />
            </span>
          </span>
          <span className="phone-sealed fx fx--stamp" style={at(5.4)}>
            <Seal closed className="phone-seal" />
            Approved. Paying Musa Grains.
          </span>
        </div>
      </div>
      <Float
        d={2.2}
        className="float--l"
        k="Account name check"
        v="MUSA GRAINS LTD matches the invoice"
      />
      <Float
        d={2.9}
        className="float--r"
        k="Last paid 2 Dec"
        v="₦1,720,000. Now ₦46,250 a bag, up 7.6%"
      />
    </div>
  );
}

function RailsScene() {
  return (
    <div className="scene scene-rails">
      <div className="rail-first fx fx--pop" style={at(0.2)}>
        <div className="vcard">
          <span className="vcard-top">
            <span className="vcard-mark">àṣẹ</span>
            <CardIcon />
          </span>
          <span className="vcard-chip" />
          <span className="mono vcard-number">•••• •••• •••• 4821</span>
          <span className="vcard-rule">Single use. Meta Ads only. $85 at most.</span>
        </div>
        <span className="rail-status fx" style={at(1.2)}>
          <CheckIcon /> Charged $85.00. No OTP needed.
        </span>
      </div>

      <div className="panel rail-row fx fx--rise" style={at(1.8)}>
        <TransferIcon className="rail-icon" />
        <span className="rail-main">
          <b>Rider: Emeka O.</b>
          <span className="rail-sub">Order 4821, picked up in Lekki Phase 1</span>
        </span>
        <span className="mono rail-amount">₦3,500</span>
        <span className="rail-steps">
          <span className="fx fx--pop" style={at(2.5)}>
            <CheckIcon /> Name matched
          </span>
          <span className="fx fx--pop" style={at(2.9)}>
            <CheckIcon /> Sent in 3 seconds
          </span>
        </span>
      </div>

      <div className="panel rail-row fx fx--rise" style={at(3.5)}>
        <BillIcon className="rail-icon" />
        <span className="rail-main">
          <b>IKEDC prepaid</b>
          <span className="rail-sub">Office meter was down to 18 units</span>
        </span>
        <span className="mono rail-amount">₦40,000</span>
        <span className="token mono" aria-label="Token 4821 0937 5520 1184 6632">
          {["4821", "0937", "5520", "1184", "6632"].map((g, i) => (
            <span key={g} className="fx fx--pop" style={at(4.1 + i * 0.22)}>
              {g}
            </span>
          ))}
        </span>
      </div>

      <div className="panel failover-strip fx fx--rise" style={at(5.5)}>
        <span className="fo-node fo-node--down">Issuer A timed out</span>
        <span className="fo-line" style={at(5.9)} />
        <span className="fo-node fx fx--pop" style={at(6.3)}>
          Issuer B paid
        </span>
        <span className="fo-note">The agent never noticed.</span>
      </div>
    </div>
  );
}

const CHAIN = [
  { id: "rcp_0417", hash: "7d15 e8a3", d: 3.1 },
  { id: "rcp_0418", hash: "e2b4 6a19", d: 3.5 },
  { id: "rcp_0419", hash: "4be1 90c2", d: 3.9 },
];

function ReceiptScene() {
  return (
    <div className="scene scene-receipt">
      <div className="paper printout fx--print" style={at(0.2)}>
        <div className="printout-head">
          <span className="mono">rcp_0419 · 07:42</span>
          <span className="fx fx--stamp printout-stamp" style={at(2.3)}>
            <Seal closed className="printout-seal" />
          </span>
        </div>
        <span className="printout-payee">Meta Ads</span>
        <span className="printout-amount mono">$85.00</span>
        <span className="printout-fx mono">₦130,764.00 at ₦1,538.40/$</span>
        <dl className="printout-rows">
          <div>
            <dt>Agent</dt>
            <dd>Growth agent</dd>
          </div>
          <div>
            <dt>Task</dt>
            <dd>Boost the Detty December jollof promo</dd>
          </div>
          <div>
            <dt>Rule</dt>
            <dd>Ad platforms, up to $400 a month</dd>
          </div>
          <div>
            <dt>Decision</dt>
            <dd>Approved by the mandate, 8 of 8 checks</dd>
          </div>
        </dl>
        <span className="printout-seal-id mono">Seal 4be1 90c2 7f3a d615</span>
      </div>
      <div className="chain">
        {CHAIN.map((c, i) => (
          <div key={c.id} className="chain-block fx fx--pop" style={at(c.d)}>
            {i > 0 && <i className="chain-link" style={at(c.d - 0.15)} />}
            <span className="mono chain-id">{c.id}</span>
            <span className="mono chain-hash">{c.hash}</span>
          </div>
        ))}
        <div className="verify fx fx--stamp" style={at(4.8)}>
          <CheckIcon /> Chain verified. Nobody edited history.
        </div>
      </div>
    </div>
  );
}

interface Chapter {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** Seconds the chapter plays before the next one. */
  readonly seconds: number;
  readonly Scene: () => ReactNode;
}

const CHAPTERS: readonly Chapter[] = [
  {
    id: "mandate",
    title: "Grant a mandate once",
    body: "Say which agent may spend, on what, up to how much, and when it must ask you. One sentence, sealed.",
    seconds: 7.5,
    Scene: MandateScene,
  },
  {
    id: "ask",
    title: "The agent asks, with a reason",
    body: "Every request carries its task. Eight checks run before a kobo moves, and the exchange rate locks.",
    seconds: 8,
    Scene: AskScene,
  },
  {
    id: "approve",
    title: "Big ones wait for you",
    body: "Above your limit, your phone shows the whole story: who, why, how much, and what you paid last time.",
    seconds: 8,
    Scene: ApproveScene,
  },
  {
    id: "rails",
    title: "Paid on the right rail",
    body: "A single-use dollar card for Meta, a transfer to a rider, a prepaid token before the lights go. If one issuer fails, the next one pays.",
    seconds: 8.5,
    Scene: RailsScene,
  },
  {
    id: "receipt",
    title: "Every payment explains itself",
    body: "A sealed receipt with the agent, the task, the rule and the rate, chained to the one before it.",
    seconds: 8,
    Scene: ReceiptScene,
  },
];

/**
 * The product, playing by itself: chapters on the left advance on their own
 * while the stage on the right acts each one out. Hover or focus holds the chapter,
 * a click jumps to a chapter, and it stops when it scrolls out of view.
 * With reduced motion nothing advances and each scene shows its last frame.
 */
export function ProductFilm() {
  const [active, setActive] = useState(0);
  const [hold, setHold] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [inView, setInView] = useState(false);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (el === null) return;
    const io = new IntersectionObserver(([e]) => setInView(e?.isIntersecting ?? false), {
      threshold: 0.35,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const paused = hold || stopped || !inView;
  const chapter = CHAPTERS[active] as Chapter;
  const Scene = chapter.Scene;

  return (
    <section
      className="section film"
      id="how"
      ref={rootRef}
      data-paused={paused ? "true" : undefined}
      data-offscreen={inView ? undefined : "true"}
      aria-labelledby="film-title"
    >
      <div className="wrap stack film-head">
        <span className="eyebrow">How it works</span>
        <h2 id="film-title">One sentence of authority. Every payment after it, explained.</h2>
        <p className="lede">
          Watch an agent for a Lagos restaurant spend for a week, from the mandate to the receipt.
        </p>
      </div>

      <div
        className="wrap film-grid"
        onPointerEnter={() => setHold(true)}
        onPointerLeave={() => setHold(false)}
        onFocus={() => setHold(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setHold(false);
        }}
      >
        <ol className="film-chapters">
          {CHAPTERS.map((c, i) => (
            <li key={c.id} className="film-chapter" data-active={i === active ? "true" : undefined}>
              <button
                type="button"
                className="film-chapter-button"
                aria-current={i === active ? "step" : undefined}
                onClick={() => setActive(i)}
              >
                <span className="mono film-chapter-n">0{i + 1}</span>
                <span className="film-chapter-title">{c.title}</span>
              </button>
              <p className="film-chapter-body">{c.body}</p>
              <span className="film-bar" aria-hidden="true">
                {i === active && (
                  <span
                    key={active}
                    className="film-bar-fill"
                    style={{ "--dur": `${c.seconds}s` } as CSSProperties}
                    onAnimationEnd={() => setActive((a) => (a + 1) % CHAPTERS.length)}
                  />
                )}
              </span>
            </li>
          ))}
        </ol>

        <div className="film-stage" aria-live="polite">
          <p className="visually-hidden">{`Scene ${active + 1} of ${CHAPTERS.length}: ${chapter.title}`}</p>
          <div className="film-scene" key={active}>
            <Scene />
          </div>
          <button
            type="button"
            className="film-toggle"
            onClick={() => setStopped((s) => !s)}
            aria-label={stopped ? "Play the walkthrough" : "Pause the walkthrough"}
          >
            {stopped ? (
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
