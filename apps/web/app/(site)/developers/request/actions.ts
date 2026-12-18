"use server";

import { v1 } from "@ase/contracts";
import { headers } from "next/headers";
import { askForKeyPublic } from "../../../_lib/public-api";

export type RequestField =
  "name" | "email" | "company" | "purpose" | "framework" | "monthlyPayments" | "callbackUrl";

export interface RequestState {
  readonly sent: boolean;
  readonly error: string | null;
  /** Which field the error is about, so the page can point at it. */
  readonly field: RequestField | null;
  /** Shown on the receipt after sending. */
  readonly email: string | null;
}

const FIELDS: readonly RequestField[] = [
  "name",
  "email",
  "company",
  "purpose",
  "framework",
  "monthlyPayments",
  "callbackUrl",
];

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
}

const refuse = (field: RequestField, error: string): RequestState => ({
  sent: false,
  field,
  error,
  email: null,
});

/** The visitor's address as Vercel saw it: the first entry it wrote. */
async function visitor(): Promise<string | null> {
  const h = await headers();
  const first = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
  if (first !== "") return first;
  const real = (h.get("x-real-ip") ?? "").trim();
  return real === "" ? null : real;
}

/**
 * Screen 52: asks for sandbox API access from the public Developers page.
 * The API checks every field again and limits requests per address; these
 * checks only save a trip. The answer is the same whoever asks.
 */
export async function requestApiAccess(_prev: RequestState, form: FormData): Promise<RequestState> {
  const name = text(form, "name");
  const email = text(form, "email");
  const company = text(form, "company");
  const purpose = text(form, "purpose");
  const framework = text(form, "framework");
  const band = text(form, "monthlyPayments");
  const callbackUrl = text(form, "callbackUrl");

  if (name.length === 0 || name.length > 120) {
    return refuse("name", "Give your name, up to 120 characters.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return refuse("email", "Give an email address we can write back to.");
  }
  if (company.length > 120) return refuse("company", "A company name can be up to 120 characters.");
  if (purpose.length === 0 || purpose.length > 1000) {
    return refuse("purpose", "Say in up to 1,000 characters what your agent will pay for.");
  }
  if (framework.length === 0 || framework.length > 120) {
    return refuse("framework", "Name the agent or framework you build with.");
  }
  const bandParsed = v1.publicKeyRequestBody.shape.monthlyPayments.safeParse(band);
  if (!bandParsed.success) {
    return refuse("monthlyPayments", "Pick roughly how many payments a month you expect.");
  }
  if (callbackUrl !== "" && !/^https:\/\/[^\s]+$/i.test(callbackUrl)) {
    return refuse("callbackUrl", "A callback address starts with https://, or leave it empty.");
  }

  const r = await askForKeyPublic(
    {
      name,
      email,
      purpose,
      framework,
      monthlyPayments: bandParsed.data,
      ...(company === "" ? {} : { company }),
      ...(callbackUrl === "" ? {} : { callbackUrl }),
    },
    await visitor(),
  );
  if (r.ok) return { sent: true, field: null, error: null, email };
  const field = FIELDS.find((f) => f === r.field) ?? null;
  return { sent: false, field, error: r.message, email: null };
}
