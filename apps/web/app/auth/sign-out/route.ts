import { NextResponse, type NextRequest } from "next/server";
import { readConfig } from "../../_lib/settings";
import { supabaseServer } from "../../_lib/supabase-server";

/** POST only, so a link or prefetch cannot sign anyone out. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== request.nextUrl.origin) {
    return new NextResponse(null, { status: 403 });
  }
  const config = readConfig();
  if (config !== null) {
    const supabase = await supabaseServer(config);
    // Ends this device's session only; other devices stay signed in.
    await supabase.auth.signOut({ scope: "local" });
  }
  return NextResponse.redirect(new URL("/sign-in", request.nextUrl.origin), 303);
}
