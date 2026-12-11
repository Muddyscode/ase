import { NextResponse, type NextRequest } from "next/server";
import { readConfig, safeNext } from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";

/**
 * Where the magic link lands. Supabase sends a one-time code; this swaps it
 * for a session (stored in cookies) and goes on to the dashboard.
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
  return NextResponse.redirect(new URL(next, url.origin));
}
