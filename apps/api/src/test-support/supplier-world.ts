/**
 * A restaurant with its people, for the supplier agent's tests (unit 65): the
 * whole API and worker over a real schema (PGlite, every migration), the mock
 * rails, and a clock the test moves.
 */
import { supabaseTokenVerifier, systemTimer, type Database } from "@ase/adapters";
import { tickWorker, type Clock, type ExecutionDeps, type Timer } from "@ase/application";
import { v1 } from "@ase/contracts";
import { freshDatabase, seedWorkspace, type SeededWorkspace } from "@ase/db/test-support";
import {
  addDays,
  instant,
  lagosDay,
  lagosTime,
  mondayOf,
  type Instant,
  type LocalDay,
} from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { PGlite } from "@electric-sql/pglite";
import type { Hono } from "hono";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { createApp } from "../create-app.js";
import { buildDeps, type ApiDeps } from "../deps.js";
import { fakeChecker, type FakeChecker } from "./fake-checker.js";
import { pgliteDatabase } from "./pglite-database.js";

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";
export const HOUR = 3_600_000;
export const naira = (n: number) => ({ minor: String(n * 100), currency: "NGN" });

export interface WorldOptions {
  /** Wraps the database the API and worker use, to break it on purpose. */
  readonly wrap?: (db: Database) => Database;
  readonly timer?: Timer;
  readonly rails?: (real: ExecutionDeps["rails"]) => ExecutionDeps["rails"];
}

export class SupplierWorld {
  now: Instant = instant(Date.now());
  readonly checker: FakeChecker = fakeChecker();
  /** A Monday at least a week from today, so nothing here depends on the day tests run. */
  readonly monday: LocalDay = addDays(mondayOf(lagosDay(instant(Date.now()))), 14);
  a!: SeededWorkspace;
  /** Records bills at the Yaba branch. */
  tunde!: string;
  deps!: ApiDeps;
  worker!: ExecutionDeps & Pick<ReturnType<typeof workerDeps>, "verify">;
  private app!: Hono;
  private sign!: (sub: string) => Promise<string>;
  private accounts = 0;

  private constructor(readonly db: PGlite) {}

  static async open(options: WorldOptions = {}): Promise<SupplierWorld> {
    const w = new SupplierWorld(await freshDatabase());
    const clock: Clock = { now: () => w.now };
    const keys = await generateKeyPair("ES256", { extractable: true });
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: "t1", alg: "ES256" };
    // The person signed in a minute ago, by the test's own clock.
    w.sign = (sub) => {
      const nowS = Math.floor(Date.now() / 1000);
      return new SignJWT({
        role: "authenticated",
        amr: [{ method: "password", timestamp: Math.floor(w.now / 1000) - 60 }],
      })
        .setProtectedHeader({ alg: "ES256", kid: "t1" })
        .setSubject(sub)
        .setIssuer(`${PROJECT}/auth/v1`)
        .setAudience("authenticated")
        .setIssuedAt(nowS - 60)
        .setExpirationTime(nowS + 600)
        .sign(keys.privateKey);
    };
    const tokens = supabaseTokenVerifier({
      projectUrl: PROJECT,
      keys: createLocalJWKSet({ keys: [jwk] }),
    });
    const plain = pgliteDatabase(w.db);
    const pg = options.wrap?.(plain) ?? plain;
    const wired = workerDeps(pg, options.timer ?? systemTimer, clock, {});
    const execution = { ...wired, rails: options.rails?.(wired.rails) ?? wired.rails };
    w.worker = execution;
    w.deps = buildDeps(pg, {
      clock,
      checker: w.checker,
      tokens,
      execution,
      receipts: wired.verify,
    });
    w.app = createApp(w.deps);
    return w;
  }

  /** A fresh business, with this much naira in its sandbox wallet. */
  async business(topUp = 200_000_000n): Promise<void> {
    this.now = instant(Date.now());
    this.checker.answer = {
      result: "consistent",
      reason: "Fits the purpose.",
      model: "fake-model",
      cached: false,
    };
    this.a = await seedWorkspace(this.db, "Iya Basira Kitchens");
    // The seed leaves a transfer half sent; its own jobs would move this wallet.
    await this.db.query("update outbox set status = 'done' where workspace_id = $1", [
      this.a.workspaceId,
    ]);
    const external = randomUUID();
    await this.db.query(
      "insert into ledger_accounts (id, workspace_id, kind, currency) values ($1, $2, 'external', 'NGN')",
      [external, this.a.workspaceId],
    );
    await this.db.query(
      `insert into ledger_entries (workspace_id, txn_id, account_id, amount_minor, currency)
       values ($1, $2, $3, $5::bigint, 'NGN'), ($1, $2, $4, -$5::bigint, 'NGN')`,
      [this.a.workspaceId, randomUUID(), this.a.walletId, external, topUp.toString()],
    );
    this.tunde = await this.person("payer", "Tunde");
    await this.name(this.a.ownerId, "Ada");
    await this.name(this.a.approverId, "Bola");
  }

  async person(role: string, name: string): Promise<string> {
    const id = randomUUID();
    await this.db.query("insert into auth.users (id) values ($1)", [id]);
    await this.db.query(
      "insert into members (workspace_id, user_id, role, approval_limit_minor) values ($1, $2, $3, $4)",
      [this.a.workspaceId, id, role, role === "approver" ? 500_000_000 : null],
    );
    await this.name(id, name);
    return id;
  }

  private async name(id: string, name: string): Promise<void> {
    await this.db.query(
      "update auth.users set raw_user_meta_data = jsonb_build_object('full_name', $2::text) where id = $1",
      [id, name],
    );
  }

  /** Makes a change no rule allows, as time or a mistake would. */
  async force(sql: string, params: unknown[]): Promise<void> {
    await this.db.exec("set session_replication_role = replica");
    try {
      await this.db.query(sql, params);
    } finally {
      await this.db.exec("set session_replication_role = origin");
    }
  }

  async call(user: string, method: string, path: string, body?: unknown, key?: string) {
    return this.app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${await this.sign(user)}`,
        [v1.WORKSPACE_HEADER]: this.a.workspaceId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(key === undefined ? {} : { "idempotency-key": key }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async ok(status: number, res: Response): Promise<unknown> {
    const body: unknown = await res.json();
    expect([res.status, body]).toEqual([status, expect.anything()]);
    return body;
  }

  async payee(label: string, replaces: string | null = null): Promise<string> {
    this.accounts += 1;
    const id = randomUUID();
    await this.db.query(
      `insert into payees (id, workspace_id, kind, label, bank_code, account_number, verified_name,
         added_by, replaces_payee_id, active_from)
       values ($1, $2, 'bank_account', $3, '058', $4, $5, $6, $7, now())`,
      [
        id,
        this.a.workspaceId,
        label,
        String(6_000_000_000 + this.accounts),
        `${label.toUpperCase()} LTD`,
        this.a.ownerId,
        replaces,
      ],
    );
    return id;
  }

  /** The owner's yes, up to this much a week; null: a payer only suggests it. */
  async supplier(label: string, weekly: number | null, extra: object = {}) {
    const payeeId = await this.payee(label);
    const res = await this.call(
      weekly === null ? this.tunde : this.a.ownerId,
      "POST",
      "/v1/suppliers",
      { payeeId, ...(weekly === null ? {} : { weeklyAllowance: naira(weekly) }), ...extra },
    );
    return v1.supplierItem.parse(await this.ok(201, res));
  }

  async approveSupplier(s: v1.SupplierItem, weekly: number, extra: object = {}) {
    const res = await this.call(this.a.ownerId, "POST", `/v1/suppliers/${s.id}/approve`, {
      payeeId: s.payeeId,
      weeklyAllowance: naira(weekly),
      ...extra,
    });
    return v1.supplierItem.parse(await this.ok(200, res));
  }

  async branch(name: string): Promise<string> {
    const res = await this.call(this.a.ownerId, "POST", "/v1/branches", { name });
    return v1.branchItem.parse(await this.ok(201, res)).id;
  }

  /** Records a bill, by Tunde unless another person is named. Returns its id. */
  async bill(
    s: v1.SupplierItem,
    amount: number,
    dueOn: LocalDay,
    more: { invoiceNumber?: string; branchId?: string; by?: string } = {},
  ): Promise<string> {
    const { by = this.tunde, ...facts } = more;
    const res = await this.call(
      by,
      "POST",
      "/v1/supplier-bills",
      { supplierId: s.id, amount: naira(amount), dueOn, ...facts },
      randomUUID(),
    );
    return v1.supplierBillItem.parse(await this.ok(201, res)).id;
  }

  async bills(status: v1.SupplierBillItem["status"]): Promise<v1.SupplierBillItem[]> {
    const res = await this.call(this.a.ownerId, "GET", `/v1/supplier-bills?status=${status}`);
    return v1.supplierBillsResponse.parse(await this.ok(200, res)).items;
  }

  /** One bill, whatever became of it. */
  async see(id: string): Promise<v1.SupplierBillItem> {
    for (const status of v1.SUPPLIER_BILL_STATUSES) {
      const found = (await this.bills(status)).find((b) => b.id === id);
      if (found !== undefined) return found;
    }
    throw new Error("no such bill");
  }

  /**
   * Answers a held payment. The database stamps an answer with its own time
   * and refuses a sign-in after it, so the clock is the real one meanwhile.
   */
  async answer(user: string, intentId: string, answer: "approve" | "decline") {
    const then = this.now;
    this.now = instant(Date.now());
    const res = await this.call(user, "POST", `/v1/approvals/${intentId}`, { answer });
    this.now = then;
    return res;
  }

  /** What the hosted worker does each minute, in its order. */
  async minuteAt(t: Instant): Promise<void> {
    this.now = t;
    await this.deps.member.expireHeld();
    await this.deps.suppliers.run();
    await tickWorker(this.worker);
  }

  /** Every hour from one time to another, both included, and twice each time. */
  async hours(from: Instant, to: Instant, each?: (t: Instant) => Promise<void>): Promise<void> {
    for (let t: number = from; t <= to; t += HOUR) {
      await this.minuteAt(instant(t));
      await this.minuteAt(instant(t + 60_000));
      await each?.(instant(t));
    }
  }

  at(day: LocalDay, hour: number): Instant {
    return lagosTime(day, hour);
  }

  /** Every payment made for a bill, in order. */
  async payments(billId: string) {
    return (
      await this.db.query<{
        id: string;
        status: string;
        auto: boolean;
        live: boolean;
        answers: number;
        sent: number;
        made: string;
      }>(
        `select i.id::text, i.status, t.auto, t.live,
                (select count(*)::int from approvals p where p.intent_id = i.id) as answers,
                (select count(*)::int from rail_attempts r
                 where r.intent_id = i.id and r.status = 'succeeded') as sent,
                to_char(i.created_at at time zone 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') as made
         from supplier_bill_attempts t join spend_intents i on i.id = t.intent_id
         where t.bill_id = $1 order by t.attempt_no`,
        [billId],
      )
    ).rows;
  }

  async wallet(): Promise<bigint> {
    const { rows } = await this.db.query<{ total: string }>(
      "select sum(amount_minor)::text as total from ledger_entries where account_id = $1",
      [this.a.walletId],
    );
    return BigInt(rows[0]!.total);
  }

  /** The titles of the notices one person has about suppliers, oldest first. */
  async told(user: string = this.a.ownerId): Promise<string[]> {
    const { rows } = await this.db.query<{ title: string }>(
      `select title from notifications
       where workspace_id = $1 and user_id = $2 and kind = 'supplier_bill' order by created_at`,
      [this.a.workspaceId, user],
    );
    return rows.map((r) => r.title);
  }
}
