/**
 * The function Vercel runs (ADR 0010, section 2.0). A plain Node (req, res)
 * handler around the Hono app, so the deploy needs no framework support:
 * scripts/build.mjs bundles this file into .vercel/output, and Vercel serves
 * that output without compiling any TypeScript itself.
 */
import { getRequestListener } from "@hono/node-server";
import { appFromEnv } from "./runtime.js";

export default getRequestListener(appFromEnv().fetch);
