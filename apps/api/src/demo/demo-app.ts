/**
 * The demo, wired as one process (ADR 0012, Q2 a): the API, the worker's
 * jobs, the mock issuers and mock Vercel. One process, so the in-memory
 * mock issuer keeps its cards between issuing and charging.
 *
 * Everything travels the real routes, in process (app.request, no network):
 *   - the issuer asks Àṣẹ about a charge with a signed request to
 *     POST /v1/webhooks/card/:issuer/authorise;
 *   - the issuer's capture arrives as a signed webhook;
 *   - Àṣẹ posts the card to mock Vercel's checkout route, the only endpoint
 *     registered for vercel.com.
 * The end-to-end test runs this same wiring over PGlite.
 */
import { randomUUID } from "node:crypto";
import {
  DEMO_INVOICES,
  httpMerchantCheckout,
  mockMerchant,
  signAuthorisation,
  systemTimer,
  type Database,
  type MockMerchant,
  type MockMerchantOptions,
} from "@ase/adapters";
import { runWorker, type JobReport } from "@ase/application";
import type { AuthorisationAnswer } from "@ase/domain";
import { workerDeps } from "@ase/worker/wiring";
import type { Hono } from "hono";
import { createApp } from "../create-app.js";
import { buildDeps, systemClock, type ApiDeps, type BuildOptions } from "../deps.js";
import { mockMerchantRoutes } from "./mock-merchant-routes.js";

export const MOCK_VERCEL_PATH = "/mock/merchants/vercel";

export interface Demo {
  readonly app: Hono;
  readonly deps: ApiDeps;
  readonly merchant: MockMerchant;
  readonly worker: ReturnType<typeof workerDeps>;
  /** Claim and run due jobs once; what ran. */
  runWorkerOnce(): Promise<readonly JobReport[]>;
}

export type DemoOptions = Pick<BuildOptions, "clock" | "checker" | "fx" | "env"> & {
  /** Mock Vercel's invoices; INV-2026-12 ($20.00) if not given. */
  readonly invoices?: MockMerchantOptions["invoices"];
};

export function demoApp(db: Database, options: DemoOptions = {}): Demo {
  const clock = options.clock ?? systemClock;
  const env = options.env ?? {};
  let app: Hono | null = null;
  const local = async (path: string, init: RequestInit): Promise<Response> => {
    if (app === null) throw new Error("the demo app is not built yet");
    return await app.request(path, init);
  };

  const worker = workerDeps(db, systemTimer, clock, env, {
    authorise: (secret) => async (_metadata, issuerId, cardRef, charge) => {
      const signed = signAuthorisation(secret, { requestId: randomUUID(), cardRef, charge });
      const res = await local(`/v1/webhooks/card/${issuerId}/authorise`, {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.rawBody,
      });
      // Anything but a clear answer: the issuer declines on its own.
      if (!res.ok) throw new Error(`authorise answered ${res.status}`);
      return (await res.json()) as AuthorisationAnswer;
    },
  });

  const merchant = mockMerchant({
    domain: "vercel.com",
    issuers: worker.mockIssuers,
    invoices: options.invoices ?? DEMO_INVOICES,
    deliver: async (issuerId, delivery) => {
      const res = await local(`/v1/webhooks/card/${issuerId}`, {
        method: "POST",
        headers: { ...delivery.headers, "content-type": "application/json" },
        body: delivery.rawBody,
      });
      if (!res.ok) throw new Error(`capture webhook answered ${res.status}`);
    },
  });

  const deps = buildDeps(db, {
    ...(options.checker === undefined ? {} : { checker: options.checker }),
    ...(options.fx === undefined ? {} : { fx: options.fx }),
    clock,
    env,
    execution: worker,
    receipts: worker.verify,
    merchants: httpMerchantCheckout({
      endpoints: { "vercel.com": `${MOCK_VERCEL_PATH}/checkout` },
      fetch: local,
    }),
  });
  const built = createApp(deps);
  built.route(MOCK_VERCEL_PATH, mockMerchantRoutes(merchant));
  app = built;

  return {
    app: built,
    deps,
    merchant,
    worker,
    runWorkerOnce: () => runWorker(worker, 10),
  };
}
