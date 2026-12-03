import { createApp } from "./create-app";

/**
 * Entry for Vercel Functions. Vercel detects src/index.ts and runs the
 * default-exported Hono app; local development uses dev-server.ts instead.
 */
const app = createApp();

export default app;
