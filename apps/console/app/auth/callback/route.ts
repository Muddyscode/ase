import { NextResponse, type NextRequest } from "next/server";
import { readConfig, safeNext } from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";

/**
 * Where the email link lands. Supabase sends a one-time code; this swaps
 * it for a session (aal1, stored in cookies) and goes on to step two, the
 * authenticator code. Nothing in the console opens on aal1.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const url = request.nextUrl;
  const next = safeNext(url.searchParams.get("next"));
  const code = url.searchParams.get("code");
  const config = readConfig();
  const fail = () => NextResponse.redirect(new URL("/sign-in?problem=link", url.origin));
  if (config === null || code === null || code.length > 512) return fail();

  const supabase = await supabaseServer(config);
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error !== null) return fail();
  const step = new URL("/sign-in/code", url.origin);
  if (next !== "/") step.searchParams.set("next", next);
  return NextResponse.redirect(step);
}
