/**
 * Migration 0025: notices and each person's choices (ADR 0016 rules 30 and
 * 31; ADR 0017).
 */
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { as, freshDatabase } from "./test-support/pglite";
import { seedWorkspace, type SeededWorkspace } from "./test-support/seed";

let db: PGlite;
let a: SeededWorkspace;
let b: SeededWorkspace;
let payer: string;

const inWs = <T>(workspaceId: string, sql: string, params: unknown[] = []) =>
  as(db, { kind: "app", workspaceId }, async (tx) => (await tx.query<T>(sql, params)).rows, true);
const asPerson = <T>(userId: string, sql: string, params: unknown[] = []) =>
  as(db, { kind: "member", userId }, async (tx) => (await tx.query<T>(sql, params)).rows, true);

async function notify(
  userId: string,
  kind = "approval_waiting",
  text = { title: "A payment is waiting", body: "Pay rider for order 4821, ₦3,500." },
  ws = a,
) {
  const intent =
    kind === "approval_waiting" || kind === "payment_problem" ? ws.transferIntentId : null;
  return inWs<{ id: string }>(
    ws.workspaceId,
    `insert into notifications (workspace_id, user_id, kind, title, body, intent_id)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [ws.workspaceId, userId, kind, text.title, text.body, intent],
  );
}

const today = async () =>
  (
    await db.query<{ day: string }>(
      "select ((now() at time zone 'Africa/Lagos')::date)::text as day",
    )
  ).rows[0]?.day;

beforeAll(async () => {
  db = await freshDatabase();
  a = await seedWorkspace(db, "Notices A");
  b = await seedWorkspace(db, "Notices B");
  payer = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [payer]);
  await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'payer')", [
    a.workspaceId,
    payer,
  ]);
});

describe("choices", () => {
  it("start from the defaults: everything on except product news", async () => {
    const wants = async (kind: string) =>
      (
        await inWs<{ ok: boolean }>(a.workspaceId, "select app.wants_notice($1, $2, $3) as ok", [
          a.workspaceId,
          payer,
          kind,
        ])
      )[0]?.ok;
    expect(await wants("approval_waiting")).toBe(true);
    expect(await wants("daily_summary")).toBe(true);
    expect(await wants("payment_problem")).toBe(true);
    expect(await wants("product_news")).toBe(false);
  });

  it("are set by each person for themselves only", async () => {
    await asPerson(
      payer,
      `insert into notification_preferences (workspace_id, user_id, product_news, daily_summary)
       values ($1, $2, true, false)`,
      [a.workspaceId, payer],
    );
    await asPerson(
      payer,
      "update notification_preferences set daily_summary = true where user_id = $1",
      [payer],
    );
    await expect(
      asPerson(
        payer,
        "insert into notification_preferences (workspace_id, user_id) values ($1, $2)",
        [a.workspaceId, a.ownerId],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asPerson(
        b.ownerId,
        "insert into notification_preferences (workspace_id, user_id) values ($1, $2)",
        [a.workspaceId, b.ownerId],
      ),
    ).rejects.toThrow(/row-level security|only a member/);
    expect(await asPerson(a.ownerId, "select user_id from notification_preferences", [])).toEqual(
      [],
    );
    await expect(
      db.query("delete from notification_preferences where user_id = $1", [payer]),
    ).rejects.toThrow(/not allowed/);
  });

  it("belong to members only", async () => {
    await expect(
      inWs(
        a.workspaceId,
        "insert into notification_preferences (workspace_id, user_id) values ($1, $2)",
        [a.workspaceId, b.ownerId],
      ),
    ).rejects.toThrow(/only a member/);
  });
});

describe("notices", () => {
  it("go to members, and are skipped when the person turned that kind off", async () => {
    expect(
      await notify(payer, "product_news", { title: "New", body: "Cards in naira." }),
    ).toHaveLength(1);
    expect(
      await notify(a.ownerId, "product_news", { title: "New", body: "Cards in naira." }),
    ).toEqual([]);
    await expect(notify(b.ownerId)).rejects.toThrow(/only to members/);
  });

  it("never carry a web address (rule 31)", async () => {
    for (const body of [
      "Approve here: https://ase.example/approve?token=1",
      "Sign in at http://x.co",
      "Go to www.example.com",
      "Open ase://approve/1",
    ]) {
      await expect(
        notify(a.ownerId, "approval_waiting", { title: "Waiting", body }),
      ).rejects.toThrow(/check constraint/);
    }
  });

  it("name their payment when they are about one", async () => {
    await expect(
      inWs(
        a.workspaceId,
        `insert into notifications (workspace_id, user_id, kind, title, body)
         values ($1, $2, 'approval_waiting', 'Waiting', 'A payment is waiting.')`,
        [a.workspaceId, a.ownerId],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("are read and emailed once, and otherwise never change", async () => {
    const [row] = await notify(a.ownerId);
    const id = row?.id ?? "";
    await asPerson(a.ownerId, "update notifications set read_at = '2000-01-01' where id = $1", [
      id,
    ]);
    const after = await db.query<{ read_at: string }>(
      "select read_at from notifications where id = $1",
      [id],
    );
    expect(new Date(String(after.rows[0]?.read_at)).getFullYear()).toBeGreaterThan(2000);
    await expect(
      // A later time than the first: two updates in one clock tick would set the same now().
      asPerson(
        a.ownerId,
        "update notifications set read_at = now() + interval '1 second' where id = $1",
        [id],
      ),
    ).rejects.toThrow(/marked read once/);
    await inWs(a.workspaceId, "update notifications set emailed_at = now() where id = $1", [id]);
    await expect(
      inWs(
        a.workspaceId,
        "update notifications set emailed_at = now() + interval '1 second' where id = $1",
        [id],
      ),
    ).rejects.toThrow(/marked emailed once/);
    await expect(
      asPerson(a.ownerId, "update notifications set body = 'x' where id = $1", [id]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("delete from notifications where id = $1", [id])).rejects.toThrow(
      /not allowed/,
    );
  });

  it("are seen only by the person they are for", async () => {
    const mine = await asPerson<{ user_id: string }>(payer, "select user_id from notifications");
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.user_id === payer)).toBe(true);
    expect(await inWs(b.workspaceId, "select id from notifications")).toEqual([]);
  });

  it("are not written by people themselves", async () => {
    await expect(
      as(db, { kind: "member", userId: a.ownerId }, (tx) =>
        tx.query(
          `insert into notifications (workspace_id, user_id, kind, title, body)
           values ($1, $2, 'product_news', 'Hi', 'Hello')`,
          [a.workspaceId, a.ownerId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("the daily summary", () => {
  it("counts what agents asked for today, once per person, for those who want it", async () => {
    const day = await today();
    await db.query("update notification_preferences set daily_summary = false where user_id = $1", [
      payer,
    ]);
    const first = await db.query<{ n: number }>("select app.daily_summaries($1::date) as n", [day]);
    const again = await db.query<{ n: number }>("select app.daily_summaries($1::date) as n", [day]);
    expect(again.rows[0]?.n).toBe(0);
    const rows = await db.query<{ user_id: string; body: string; workspace_id: string }>(
      `select user_id, body, workspace_id from notifications
       where kind = 'daily_summary' and summary_day = $1::date`,
      [day],
    );
    expect(rows.rows.length).toBe(first.rows[0]?.n);
    const inA = rows.rows.filter((r) => r.workspace_id === a.workspaceId);
    expect(inA.map((r) => r.user_id).sort()).toEqual([a.ownerId, a.approverId].sort());
    expect(inA[0]?.body).toBe(
      "Your agents asked for 3 payments today: 0 paid, 0 waiting for approval, 0 stopped.",
    );
  });

  it("leaves out other days", async () => {
    expect(
      (await db.query<{ n: number }>("select app.daily_summaries('2001-01-01') as n")).rows[0]?.n,
    ).toBe(0);
  });

  it("covers sandboxes too, and says no real money moved (0046)", async () => {
    const day = await today();
    const sandbox = await seedWorkspace(db, "Tola Test");
    await db.query(
      "update workspaces set kind = 'sandbox', sandbox_status = 'active', daily_intent_limit = 50 where id = $1",
      [sandbox.workspaceId],
    );
    await db.query("select app.daily_summaries($1::date)", [day]);
    const rows = await db.query<{ title: string; body: string }>(
      `select title, body from notifications
       where kind = 'daily_summary' and workspace_id = $1 and summary_day = $2::date`,
      [sandbox.workspaceId, day],
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows[0]).toEqual({
      title: "Your sandbox agents today",
      body: "In your sandbox, no real money moved. Your agents asked for 3 payments today: 0 paid, 0 waiting for approval, 0 stopped.",
    });
  });
});
