import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, readConfig } from "./app/_lib/settings";

/**
 * Runs before every dashboard request (Next 16 renamed middleware to proxy).
 *
 * 1. Refreshes the Supabase session and writes the new cookies, because pages
 *    cannot set cookies themselves.
 * 2. Sends anyone with no session to /sign-in. Not on /invite: someone who
 *    opens an invitation signed out is told there to sign in, and the page
 *    keeps the invitation for when they come back.
 *
 * This is a convenience, not the lock. The lock is the API, which verifies
 * the token on every call and decides what the person may see or do.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const open = request.nextUrl.pathname === "/invite";
  const config = readConfig();
  if (config === null) return open ? NextResponse.next({ request }) : toSignIn(request);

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

  // Refreshes an expired access token with the refresh token, if needed.
  const { data } = await supabase.auth.getSession();
  if (data.session === null && !open) return toSignIn(request);
  response.headers.set("cache-control", "private, no-store");
  return response;
}

function toSignIn(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/sign-in";
  url.search = "";
  // The consent screen keeps its request; safeNext checks it on the way back.
  const back =
    request.nextUrl.pathname === "/oauth/consent"
      ? `${request.nextUrl.pathname}${request.nextUrl.search}`
      : request.nextUrl.pathname;
  url.searchParams.set("next", back);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/app", "/app/:path*", "/invite", "/oauth/consent"],
};
