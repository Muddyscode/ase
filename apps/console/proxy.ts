import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, readConfig } from "./app/_lib/settings";

/**
 * Runs before every console request (Next 16 calls middleware "proxy").
 *
 * 1. Refreshes the Supabase session and writes the new cookies, because
 *    pages cannot set cookies themselves.
 * 2. Sends anyone with no session to /sign-in, except on the sign-in pages.
 *
 * A convenience, not the lock. The API checks the operator table, the
 * authenticator code (aal2) and the console session on every call.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  const open = path === "/sign-in" || path.startsWith("/auth/");
  const config = readConfig();
  if (config === null) return open ? NextResponse.next() : toSignIn(request);

  let response = NextResponse.next({ request });
  const supabase = createServerClient(config.supabaseUrl, config.supabaseKey, {
    cookieOptions: SESSION_COOKIE,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  const { data } = await supabase.auth.getSession();
  if (data.session === null && !open) return toSignIn(request);
  return response;
}

function toSignIn(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  const from = request.nextUrl.pathname;
  url.pathname = "/sign-in";
  url.search = "";
  if (from !== "/" && from !== "/sign-in/code") url.searchParams.set("next", from);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/|favicon.ico|robots.txt).*)"],
};
