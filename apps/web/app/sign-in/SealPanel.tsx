import { Wordmark } from "../_components/Wordmark";

/**
 * The art half of the sign-in and request-access pages: the meaning of the
 * word and the seal. The seal reads `data-stage` from the page's `.signin`
 * root, so each page moves it by setting one attribute.
 */
export function SealPanel({ caption }: { caption: string }) {
  return (
    <aside className="signin-art" aria-hidden="true">
      <p className="signin-meaning-label">
        <Wordmark /> <span>Yoruba</span>
      </p>
      <p className="signin-meaning">The authority to make a thing happen.</p>

      <div className="signin-seal-wrap">
        <svg className="signin-seal" viewBox="0 0 200 200">
          <circle className="ripple ripple-1" cx="100" cy="100" r="80" />
          <circle className="ripple ripple-2" cx="100" cy="100" r="80" />
          <g className="dial">
            {Array.from({ length: 60 }, (_, i) => (
              <line
                key={i}
                x1="100"
                y1="6"
                x2="100"
                y2={i % 5 === 0 ? "14" : "10"}
                transform={`rotate(${i * 6} 100 100)`}
              />
            ))}
          </g>
          <g className="turn">
            <circle className="ring" cx="100" cy="100" r="72" pathLength={100} />
          </g>
          <circle className="dot" cx="100" cy="100" r="11" />
        </svg>
      </div>

      <div className="signin-art-foot">
        <p className="signin-caption">{caption}</p>
        <p className="signin-creed">Your agents ask. You grant àṣẹ. Every payment is sealed.</p>
      </div>
    </aside>
  );
}
