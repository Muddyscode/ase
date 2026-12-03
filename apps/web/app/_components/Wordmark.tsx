/** `àṣẹ` with the two underdots drawn in seal vermilion (blueprint section 6). */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`wordmark ${className}`} role="img" aria-label="àṣẹ">
      <span aria-hidden="true">
        à<span className="underdot">s</span>
        <span className="underdot">e</span>
      </span>
    </span>
  );
}
