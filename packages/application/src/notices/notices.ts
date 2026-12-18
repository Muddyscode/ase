/**
 * A person's notices (ADR 0018, 4.7): the list with an unread count,
 * marking read, and the four switches. Every role has notices, so every
 * member may use these, and each sees only their own.
 */
import type { Member } from "../member/ports";
import {
  DEFAULT_NOTICE_PREFERENCES,
  type NoticeCursor,
  type NoticePreferences,
  type NoticeRecord,
  type NoticesStore,
} from "./ports";

export const NOTICES_PAGE_MAX = 50;
/** The most ids one mark-read call takes (the contract's limit). */
export const MARK_READ_MAX = 50;

export interface NoticesPage {
  readonly items: readonly NoticeRecord[];
  readonly next: NoticeCursor | null;
  readonly unread: number;
}

export function listNotices(store: NoticesStore) {
  return (member: Member, before: NoticeCursor | null, limit: number): Promise<NoticesPage> => {
    const size = Math.min(Math.max(Math.trunc(limit), 1), NOTICES_PAGE_MAX);
    return store.inWorkspace(member.workspaceId, async (tx) => {
      // One extra row says whether another page exists.
      const rows = await tx.list(member.userId, before, size + 1);
      const items = rows.slice(0, size);
      const last = items.at(-1);
      return {
        items,
        next:
          rows.length > size && last !== undefined
            ? { createdAt: last.createdAt, id: last.id }
            : null,
        unread: await tx.unread(member.userId),
      };
    });
  };
}

export type MarkRead = { readonly ids: readonly string[] } | { readonly all: true };

export type MarkReadOutcome =
  | { readonly kind: "too_many" }
  | { readonly kind: "marked"; readonly marked: number; readonly unread: number };

export function markNoticesRead(store: NoticesStore) {
  return async (member: Member, which: MarkRead): Promise<MarkReadOutcome> => {
    const ids = "ids" in which ? [...new Set(which.ids.map((id) => id.toLowerCase()))] : null;
    if (ids !== null && (ids.length === 0 || ids.length > MARK_READ_MAX)) {
      return { kind: "too_many" };
    }
    return store.inWorkspace(member.workspaceId, async (tx) => {
      // Already read, someone else's or unknown ids change nothing (rule 31).
      const marked = await tx.markRead(member.userId, ids);
      return { kind: "marked", marked, unread: await tx.unread(member.userId) } as const;
    });
  };
}

export function getNoticePreferences(store: NoticesStore) {
  return (member: Member): Promise<NoticePreferences> =>
    store.inWorkspace(
      member.workspaceId,
      async (tx) => (await tx.preferences(member.userId)) ?? DEFAULT_NOTICE_PREFERENCES,
    );
}

export function setNoticePreferences(store: NoticesStore) {
  return (member: Member, next: NoticePreferences): Promise<NoticePreferences> =>
    store.inWorkspace(member.workspaceId, (tx) => tx.savePreferences(member.userId, next));
}
