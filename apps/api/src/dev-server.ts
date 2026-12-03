import { serve } from "@hono/node-server";
import { createApp } from "./create-app.js";

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return 3001;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got "${raw}"`);
  }
  return port;
}

const port = readPort(process.env["PORT"]);

serve({ fetch: createApp().fetch, port }, (info) => {
  console.log(`ase api listening on http://localhost:${info.port}`);
});
