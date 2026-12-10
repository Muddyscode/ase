/**
 * The stdio smoke test (ADR 0012, 2.8): build the one file Claude Desktop
 * runs, start it the same way, list the tools and call check_budget
 * against a stand-in API. On stdio, stdout is the channel to Claude, so
 * every line on it must be a JSON-RPC message.
 */
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const outfile = `${root}dist/ase-mcp.test.js`;
const KEY = "ase_sk_abcdefghijkl_0123456789abcdef";
let api: Server;
let apiUrl: string;
let authSeen = "";

beforeAll(async () => {
  await build({
    entryPoints: [`${root}src/main.ts`],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: {
      js: "import { createRequire as __aseCreateRequire } from 'node:module'; const require = __aseCreateRequire(import.meta.url);",
    },
    logLevel: "silent",
  });
  api = createServer((req, res) => {
    authSeen = req.headers.authorization ?? "";
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/budget") {
      const m = (minor: string) => ({ minor, currency: "USD" });
      res.end(
        JSON.stringify({
          mandateVersion: 1,
          active: true,
          period: "month",
          periodStart: "2026-11-30T23:00:00.000Z",
          periodEnd: "2026-12-31T23:00:00.000Z",
          budget: m("40000"),
          committed: m("2000"),
          awaitingApproval: m("0"),
          remaining: m("38000"),
          singlePaymentCap: m("20000"),
          approvalThreshold: m("10000"),
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(
      JSON.stringify({ error: { code: "not_found", message: "No such route.", details: null } }),
    );
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}, 60_000);

afterAll(() => {
  api.close();
});

describe("the built stdio server", () => {
  it("speaks only JSON-RPC on stdout, lists six tools and answers check_budget", async () => {
    const child = spawn(process.execPath, [outfile], {
      env: { ...process.env, ASE_API_URL: apiUrl, ASE_AGENT_KEY: KEY },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    const waitFor = async (id: number) => {
      for (let i = 0; i < 200; i++) {
        const found = stdout
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as { id?: number; result?: unknown })
          .find((m) => m.id === id);
        if (found !== undefined) return found;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`no answer to ${id}; stderr: ${stderr}`);
    };

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    });
    await waitFor(1);
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const list = (await waitFor(2)).result as { tools: { name: string }[] };
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "check_budget", arguments: {} },
    });
    const budget = (await waitFor(3)).result as { content: { text: string }[] };
    child.kill();

    expect(list.tools).toHaveLength(6);
    expect(budget.content[0]?.text).toContain("left $380.00");
    expect(authSeen).toBe(`Bearer ${KEY}`);
    // Every stdout line is protocol; the ready line went to stderr.
    for (const line of stdout.split("\n").filter((l) => l !== "")) {
      expect((JSON.parse(line) as { jsonrpc?: string }).jsonrpc).toBe("2.0");
    }
    expect(stderr).toContain("ase-mcp: ready");
    expect(stderr).not.toContain(KEY);
  });

  it("refuses to start without an agent key", async () => {
    const child = spawn(process.execPath, [outfile], {
      env: { ...process.env, ASE_AGENT_KEY: "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const code = await new Promise<number | null>((r) => child.on("exit", r));
    expect(code).toBe(1);
  });
});
