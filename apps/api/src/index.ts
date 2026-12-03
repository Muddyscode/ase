import { Hono } from "hono";
import { createApp } from "./create-app.js";

/**
 * Entry for Vercel Functions. Vercel detects src/index.ts, requires the file
 * to import hono itself, and runs the default-exported app. The routes live
 * in create-app.ts and are mounted at the root; local development uses
 * dev-server.ts instead.
 */
const app = new Hono();
app.route("/", createApp());

export default app;
