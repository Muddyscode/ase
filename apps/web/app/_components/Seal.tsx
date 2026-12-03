/**
 * The seal: an open ring (authority not yet given). When closed, the ring
 * joins and the vermilion dot drops into its centre. One shape, used for the
 * preloader, the approval moment and the receipt stamp.
 */
export function Seal({
  closed,
  className = "",
  hairline = false,
}: {
  closed: boolean;
  className?: string;
  hairline?: boolean;
}) {
  return (
    <svg
      className={`seal${hairline ? " seal--hairline" : ""} ${className}`}
      viewBox="0 0 100 100"
      data-state={closed ? "closed" : "open"}
      aria-hidden="true"
      focusable="false"
    >
      <circle className="seal-ring" cx="50" cy="50" r="40" pathLength={100} />
      <circle className="seal-dot" cx="50" cy="50" r={hairline ? 4 : 7} />
    </svg>
  );
}
