import { NextResponse, type NextRequest } from "next/server";
import { CONSOLE_COOKIE } from "../../_lib/settings";

/**
 * The API said the console session is over (8 hours, 30 idle minutes, or
 * signed out elsewhere). Forget its id and start again at step one. It only
 * clears this site's own cookie, so a link to it can do no harm.
 */
export function GET(request: NextRequest): NextResponse {
  const res = NextResponse.redirect(new URL("/sign-in?problem=ended", request.nextUrl.origin));
  res.cookies.delete(CONSOLE_COOKIE);
  return res;
}
