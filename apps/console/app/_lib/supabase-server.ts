import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { SESSION_COOKIE, type ConsoleConfig } from "./settings";

/**
 * A Supabase client for one server render or action, reading the session
 * from the request's cookies. Pages cannot set cookies, so a refresh there
 * is ignored; proxy.ts refreshes the session before every request, and
 * actions and route handlers can write the new cookies themselves.
 */
export async function supabaseServer(config: ConsoleConfig): Promise<SupabaseClient> {
  const jar = await cookies();
  return createServerClient(config.supabaseUrl, config.supabaseKey, {
    cookieOptions: SESSION_COOKIE,
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) jar.set(name, value, options);
        } catch {
          // A page render, where cookies are read-only. proxy.ts has
          // already refreshed the session for this request.
        }
      },
    },
  });
}
