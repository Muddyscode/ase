import { readConfig } from "./settings";
import { hintsFromToken, NO_HINTS, type SignUpHints } from "./sign-up";
import { supabaseServer } from "./supabase-server";

/**
 * What the person said when they signed up, read from their session cookie
 * (no call to Supabase). Only ever used to fill in forms they can change.
 */
export async function signUpHints(): Promise<SignUpHints> {
  const config = readConfig();
  if (config === null) return NO_HINTS;
  try {
    const supabase = await supabaseServer(config);
    const { data } = await supabase.auth.getSession();
    return hintsFromToken(data.session?.access_token);
  } catch {
    return NO_HINTS;
  }
}
