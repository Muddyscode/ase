import { describe, expect, it } from "vitest";
import { ago, pauseDetail, pauseWords, searchMatches, type SearchItem } from "./format";

// 18 Dec 2026, 13:00 UTC = 14:00 in Lagos (UTC+1).
const NOW = Date.UTC(2026, 11, 18, 13, 0);

describe("pauseWords", () => {
  it("says the agent is working when not paused", () => {
    expect(pauseWords({ paused: false, until: null, since: null }, NOW)).toBe("Agent working");
  });

  it("gives the Lagos time for a pause that ends today", () => {
    const until = new Date(NOW + 3_600_000).toISOString();
    expect(pauseWords({ paused: true, until, since: null }, NOW)).toBe("Paused until 15:00");
  });

  it("says tomorrow for a pause until the morning", () => {
    const until = new Date(Date.UTC(2026, 11, 19, 7, 0)).toISOString();
    expect(pauseWords({ paused: true, until, since: null }, NOW)).toBe(
      "Paused until 08:00 tomorrow",
    );
  });

  it("counts the day in Lagos, not UTC", () => {
    // 23:30 UTC is 00:30 the next day in Lagos.
    const late = Date.UTC(2026, 11, 18, 23, 30);
    const until = new Date(Date.UTC(2026, 11, 19, 7, 0)).toISOString();
    expect(pauseWords({ paused: true, until, since: null }, late)).toBe("Paused until 08:00");
  });

  it("has no time for a pause until resumed", () => {
    expect(pauseWords({ paused: true, until: null, since: null }, NOW)).toBe("Agent paused");
    expect(pauseDetail({ paused: true, until: null, since: null }, NOW)).toMatch(/resumes it/);
  });
});

describe("ago", () => {
  it("rounds down to the largest unit", () => {
    expect(ago(new Date(NOW - 20_000).toISOString(), NOW)).toBe("just now");
    expect(ago(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe("5 min ago");
    expect(ago(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe("3 h ago");
    expect(ago(new Date(NOW - 26 * 3_600_000).toISOString(), NOW)).toBe("1 day ago");
    expect(ago(new Date(NOW - 50 * 3_600_000).toISOString(), NOW)).toBe("2 days ago");
  });

  it("never says a time in the future", () => {
    expect(ago(new Date(NOW + 60_000).toISOString(), NOW)).toBe("just now");
  });
});

const item = (id: string, group: SearchItem["group"], title: string, words = ""): SearchItem => ({
  id,
  group,
  title,
  detail: "",
  words,
  href: "/app",
  action: null,
});

describe("searchMatches", () => {
  const items = [
    item("home", "Pages", "Home"),
    item("receipts", "Pages", "Receipts"),
    item("p1", "Payments", "Diesel for the generator", "fuelbot ₦45,000"),
    item("p2", "Payments", "Receipts printer paper", "officebot"),
  ];

  it("shows pages and actions, not payments, before anything is typed", () => {
    expect(searchMatches("  ", items).map((i) => i.id)).toEqual(["home", "receipts"]);
  });

  it("needs every word, in any order, and ignores case", () => {
    expect(searchMatches("GENERATOR diesel", items).map((i) => i.id)).toEqual(["p1"]);
    expect(searchMatches("fuelbot", items).map((i) => i.id)).toEqual(["p1"]);
    expect(searchMatches("diesel officebot", items)).toEqual([]);
  });

  it("puts title matches first, then keeps the order", () => {
    const words = [item("a", "Payments", "Paper", "receipts"), ...items];
    expect(searchMatches("receipts", words).map((i) => i.id)).toEqual(["receipts", "p2", "a"]);
  });

  it("stops at the limit", () => {
    expect(searchMatches("e", items, 2)).toHaveLength(2);
  });
});

describe("searchMatches groups", () => {
  it("keeps pages, actions and payments together in that order", () => {
    const mixed = [
      item("p", "Payments", "Pause payroll"),
      item("a", "Actions", "Pause the agent"),
      item("g", "Pages", "Notifications", "pause"),
    ];
    expect(searchMatches("pause", mixed).map((i) => i.id)).toEqual(["g", "a", "p"]);
  });
});
