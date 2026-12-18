/**
 * Words for the app shell (unit 39): the pause control, search and notices.
 * Pure, so they are tested without a browser. Times are Lagos time, because
 * pausing "until morning" means 08:00 in Lagos (ADR 0016, rule 20).
 */

export interface Pause {
  readonly paused: boolean;
  readonly until: string | null;
  readonly since: string | null;
}

const LAGOS = "Africa/Lagos";

/** "14:05" in Lagos time. */
export function lagosClock(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: LAGOS,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

/** The Lagos calendar day, "2026-12-18", to tell today from tomorrow. */
function lagosDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: LAGOS }).format(ms);
}

/** What the pause control says: short enough for the bar. */
export function pauseWords(p: Pause, nowMs: number): string {
  if (!p.paused) return "Agent working";
  if (p.until === null) return "Agent paused";
  const until = Date.parse(p.until);
  if (Number.isNaN(until)) return "Agent paused";
  if (lagosDay(until) === lagosDay(nowMs)) return `Paused until ${lagosClock(until)}`;
  if (lagosDay(until) === lagosDay(nowMs + 86_400_000)) {
    return `Paused until ${lagosClock(until)} tomorrow`;
  }
  return "Agent paused";
}

/** The sentence under the dialog's title. */
export function pauseDetail(p: Pause, nowMs: number): string {
  if (!p.paused) {
    return "While it's paused, the agent can't pay on its own. Its requests still come in and wait for a person. Nothing already sent is reversed.";
  }
  if (p.until === null) return "The agent stays paused until an owner resumes it.";
  return `${pauseWords(p, nowMs)}, Lagos time. An owner can resume it sooner.`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string, nowMs: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const s = Math.max(0, Math.floor((nowMs - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}

const GROUPS: readonly SearchItem["group"][] = ["Pages", "Actions", "Payments"];

export interface SearchItem {
  readonly id: string;
  readonly group: "Pages" | "Actions" | "Payments";
  readonly title: string;
  readonly detail: string;
  /** Extra words that match but are not shown, such as the agent's name. */
  readonly words: string;
  readonly href: string | null;
  /** Set for actions the palette runs itself, such as opening the pause dialog. */
  readonly action: "pause" | null;
}

/**
 * Every word of the query must appear somewhere in the item, in any order.
 * Results stay in their groups (pages, actions, payments); inside a group,
 * title matches come first, then the original order. At most `limit`.
 */
export function searchMatches(
  query: string,
  items: readonly SearchItem[],
  limit = 12,
): SearchItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.filter((i) => i.group !== "Payments").slice(0, limit);
  const scored: { item: SearchItem; score: number; at: number }[] = [];
  items.forEach((item, at) => {
    const title = item.title.toLowerCase();
    const all = `${title} ${item.detail} ${item.words}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) return;
    const score = words.filter((w) => title.includes(w)).length;
    scored.push({ item, score, at });
  });
  scored.sort(
    (a, b) =>
      GROUPS.indexOf(a.item.group) - GROUPS.indexOf(b.item.group) ||
      b.score - a.score ||
      a.at - b.at,
  );
  return scored.slice(0, limit).map((s) => s.item);
}
