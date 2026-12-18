import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { sessionsApi } from "../../_lib/console-api";
import { CONSOLE_COOKIE, readConfig, sessionIdFrom } from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";

/**
 * Ends the console session in the database (so its id is useless even if
 * copied), then this device's Supabase session. POST only, from this site
 * only, so a link or prefetch cannot sign anyone out.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== request.nextUrl.origin) {
    return new NextResponse(null, { status: 403 });
  }
  const jar = await cookies();
  const session = sessionIdFrom(jar.get(CONSOLE_COOKIE)?.value);
  if (session !== null) await sessionsApi.end(session);
  const config = readConfig();
  if (config !== null) {
    const supabase = await supabaseServer(config);
    await supabase.auth.signOut({ scope: "local" });
  }
  const res = NextResponse.redirect(new URL("/sign-in", request.nextUrl.origin), 303);
  res.cookies.delete(CONSOLE_COOKIE);
  return res;
}
