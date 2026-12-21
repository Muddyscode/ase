/** `àṣẹ` with the two underdots drawn in seal vermilion, as on the public site. */
export function Wordmark() {
  return (
    <span className="wordmark" role="img" aria-label="àṣẹ">
      <span aria-hidden="true">
        à<span className="underdot">s</span>
        <span className="underdot">e</span>
      </span>
    </span>
  );
}
