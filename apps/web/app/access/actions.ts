"use server";

import { accountApi } from "../_lib/member-api";

export interface AccessState {
  readonly sent: boolean;
  readonly error: string | null;
  /** Which field the error is about, so the page can point at it. */
  readonly field: "name" | "building" | "company" | null;
}

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Asks for sandbox access (ADR 0015, rules 4 to 6). The API checks every
 * length and the one-open-request rule again; these checks only save a trip.
 */
export async function askForAccess(_prev: AccessState, form: FormData): Promise<AccessState> {
  const name = text(form, "name");
  const building = text(form, "building");
  const company = text(form, "company");
  if (name.length === 0 || name.length > 100) {
    return { sent: false, field: "name", error: "Give your name, up to 100 characters." };
  }
  if (building.length === 0 || building.length > 500) {
    return {
      sent: false,
      field: "building",
      error: "Say in up to 500 characters what you will build with Àṣẹ.",
    };
  }
  if (company.length > 100) {
    return { sent: false, field: "company", error: "A company name can be up to 100 characters." };
  }
  const r = await accountApi.requestAccess({
    name,
    building,
    ...(company === "" ? {} : { company }),
  });
  if (r.ok) return { sent: true, field: null, error: null };
  const details = typeof r.details === "object" && r.details !== null ? r.details : {};
  const field =
    "field" in details &&
    (details.field === "name" || details.field === "building" || details.field === "company")
      ? details.field
      : null;
  return { sent: false, field, error: r.message };
}
