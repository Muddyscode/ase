/**
 * Notices (ADR 0018, 4.7): a person's own notices, newest first with the
 * unread count, marking them read, and the four switches. Every role has
 * them. An agent key has no notices: it gets 403.
 */
import type { NoticeRecord } from "@ase/application";
import { v1 } from "@ase/contracts";
import { instant } from "@ase/domain";
import { Hono, type MiddlewareHandler } from "hono";
import { bearsAgentKey, memberAuth, type MemberEnv } from "../auth.js";
import type { ApiDeps } from "../deps.js";
import { fail } from "../http.js";
import { readBody } from "./body.js";

/** `<created at, epoch ms>_<id>`, like the payments list. */
const CURSOR = /^(\d{1,15})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const iso = (ms: number) => new Date(ms).toISOString();

export const noticeWire = (n: NoticeRecord): v1.NotificationItem => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  intentId: n.intentId,
  repeatingId: n.repeatingId,
  supplierId: n.supplierId,
  billId: n.billId,
  createdAt: iso(n.createdAt),
  readAt: n.readAt === null ? null : iso(n.readAt),
});

export function noticesRoutes(deps: ApiDeps): Hono<MemberEnv> {
  const app = new Hono<MemberEnv>();
  const people: MiddlewareHandler<MemberEnv> = async (c, next) => {
    if (bearsAgentKey(c.req.header("authorization"))) {
      return fail(c, 403, "forbidden", "Notices are for people. An agent key has none.");
    }
    return memberAuth(deps)(c, next);
  };
  for (const path of ["/notifications", "/notifications/*", "/notification-preferences"]) {
    app.use(path, people);
  }

  app.get("/notifications", async (c) => {
    const q = v1.pageQuery.safeParse(c.req.query());
    const cursor = q.success && q.data.before !== undefined ? CURSOR.exec(q.data.before) : null;
    if (!q.success || (q.data.before !== undefined && cursor === null)) {
      return fail(c, 400, "validation_failed", "Use before (a cursor) and limit 1 to 50.");
    }
    const page = await deps.notices.list(
      c.get("member"),
      cursor === null
        ? null
        : { createdAt: instant(Number(cursor[1])), id: (cursor[2] as string).toLowerCase() },
      q.data.limit,
    );
    return c.json<v1.NotificationsResponse>({
      items: page.items.map(noticeWire),
      next: page.next === null ? null : `${page.next.createdAt}_${page.next.id}`,
      unread: page.unread,
    });
  });

  app.post("/notifications/read", async (c) => {
    const body = await readBody(c, v1.markReadRequest);
    if (!body.ok) return body.response;
    const out = await deps.notices.markRead(c.get("member"), body.value);
    if (out.kind === "too_many") {
      return fail(c, 422, "validation_failed", "Mark 1 to 50 notices at a time, or all of them.");
    }
    return c.json<v1.MarkReadResponse>({ marked: out.marked, unread: out.unread });
  });

  app.get("/notification-preferences", async (c) =>
    c.json<v1.NotificationPreferences>(await deps.notices.preferences(c.get("member"))),
  );

  app.put("/notification-preferences", async (c) => {
    const body = await readBody(c, v1.notificationPreferences);
    if (!body.ok) return body.response;
    return c.json<v1.NotificationPreferences>(
      await deps.notices.setPreferences(c.get("member"), body.value),
    );
  });

  return app;
}
