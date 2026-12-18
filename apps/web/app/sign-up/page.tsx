import { cleanSource } from "../_lib/sign-up";
import "../sign-in/signin.css";
import "./signup.css";
import { SignUpView } from "./SignUpView";

export const metadata = { title: "Sign up" };

/** Screen 13. `utm_source` is kept with the new account (spec, UTM tracking). */
export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params["utm_source"];
  return <SignUpView source={cleanSource(typeof raw === "string" ? raw : null)} />;
}
