/** "Scroll to explore", with a line that draws itself downward. */
export function ScrollCue() {
  return (
    <a href="#night" className="scroll-cue caption">
      Scroll to explore
      <span className="scroll-cue-line" aria-hidden="true" />
    </a>
  );
}
