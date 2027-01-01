import { WorkspaceId, instant } from "@ase/domain";
import { describe, expect, it } from "vitest";
import type { Member } from "../member/ports";
import {
  getNoticePreferences,
  listNotices,
  markNoticesRead,
  setNoticePreferences,
} from "./notices";
import type { NoticePreferences, NoticeRecord, NoticesStore } from "./ports";

const WS = WorkspaceId("00000000-0000-4000-8000-000000000001");
const me: Member = { userId: "me", workspaceId: WS, role: "finance_viewer" };

interface Row extends NoticeRecord {
  readonly userId: string;
}

function world(rows: Row[]) {
  const prefs = new Map<string, NoticePreferences>();
  const store: NoticesStore = {
    inWorkspace: (_ws, fn) =>
      fn({
        list: (userId, before, limit) =>
          Promise.resolve(
            rows
              .filter((r) => r.userId === userId)
              .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
              .filter(
                (r) =>
                  before === null ||
                  r.createdAt < before.createdAt ||
                  (r.createdAt === before.createdAt && r.id < before.id),
              )
              .slice(0, limit),
          ),
        unread: (userId) =>
          Promise.resolve(rows.filter((r) => r.userId === userId && r.readAt === null).length),
        markRead: (userId, ids) => {
          let n = 0;
          rows.forEach((r, i) => {
            if (r.userId !== userId || r.readAt !== null) return;
            if (ids !== null && !ids.includes(r.id)) return;
            rows[i] = { ...r, readAt: instant(99) };
            n += 1;
          });
          return Promise.resolve(n);
        },
        preferences: (userId) => Promise.resolve(prefs.get(userId) ?? null),
        savePreferences: (userId, next) => {
          prefs.set(userId, next);
          return Promise.resolve(next);
        },
      }),
  };
  return { store, rows };
}

const notice = (id: string, at: number, userId = "me"): Row => ({
  id,
  userId,
  kind: "product_news",
  title: "News",
  body: "Something new",
  intentId: null,
  repeatingId: null,
  supplierId: null,
  billId: null,
  createdAt: instant(at),
  readAt: null,
});

describe("notices", () => {
  it("lists this person's notices newest first, a page at a time, with the unread count", async () => {
    const { store } = world([
      notice("a", 1),
      notice("b", 2),
      notice("c", 3),
      notice("x", 4, "you"),
    ]);
    const first = await listNotices(store)(me, null, 2);
    expect(first.items.map((n) => n.id)).toEqual(["c", "b"]);
    expect(first.unread).toBe(3);
    expect(first.next).toEqual({ createdAt: 2, id: "b" });
    const second = await listNotices(store)(me, first.next, 2);
    expect(second.items.map((n) => n.id)).toEqual(["a"]);
    expect(second.next).toBeNull();
  });

  it("marks some or all read, never another person's", async () => {
    const { store, rows } = world([notice("a", 1), notice("b", 2), notice("x", 3, "you")]);
    expect(await markNoticesRead(store)(me, { ids: ["A", "x"] })).toEqual({
      kind: "marked",
      marked: 1,
      unread: 1,
    });
    expect(await markNoticesRead(store)(me, { all: true })).toEqual({
      kind: "marked",
      marked: 1,
      unread: 0,
    });
    expect(rows.find((r) => r.id === "x")?.readAt).toBeNull();
    expect(await markNoticesRead(store)(me, { ids: [] })).toEqual({ kind: "too_many" });
  });

  it("answers the defaults until a person changes them", async () => {
    const { store } = world([]);
    expect(await getNoticePreferences(store)(me)).toEqual({
      approvalsWaiting: true,
      dailySummary: true,
      paymentProblems: true,
      productNews: false,
      repeatingPayments: true,
    });
    const next = {
      approvalsWaiting: true,
      dailySummary: false,
      paymentProblems: true,
      productNews: true,
      repeatingPayments: false,
    };
    expect(await setNoticePreferences(store)(me, next)).toEqual(next);
    expect(await getNoticePreferences(store)(me)).toEqual(next);
  });
});
