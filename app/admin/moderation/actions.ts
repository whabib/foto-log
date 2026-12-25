"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/admin-server";
import { getCurrentUser } from "@/lib/auth";
import { forgetBlobAccess } from "@/lib/blob-proxy-server";
import { resolveActor } from "@/lib/identity";
import { labelSubject } from "@/lib/moderation";
import { clearOverride, setOverride } from "@/lib/moderation-server";
import { log } from "@/lib/log";

export type OverrideChange = "show" | "hide" | "clear";
export type OverrideResult = { ok: true } | { ok: false; message: string };

const NOTE_MAX = 300;

/** Admins only: shows a labeled subject anyway, hides it, or goes back to following its labels. */
export async function changeOverride(subject: string, change: OverrideChange, note = ""): Promise<OverrideResult> {
  const user = await getCurrentUser();
  if (!user || !(await isAdmin(user.did))) return { ok: false, message: "Only admins can do that." };
  const parsed = typeof subject === "string" ? labelSubject(subject) : null;
  if (!parsed) return { ok: false, message: "That isn't an account or a post." };
  const why = typeof note === "string" ? note.trim().slice(0, NOTE_MAX) || null : null;
  try {
    if (change === "clear") await clearOverride(subject, user.did);
    else if (change === "show" || change === "hide") await setOverride(subject, change, user.did, why);
    else return { ok: false, message: "That isn't something this page can do." };
  } catch (err) {
    log.error("Couldn't change a moderation override", { subject, change, err });
    return { ok: false, message: "That didn't work. Please try again." };
  }
  // An account shown or hidden changes whether its images may be served.
  forgetBlobAccess(parsed.did);
  revalidatePath("/admin/moderation");
  return { ok: true };
}

/** Admins only: hides an account (by handle or DID) or a record (by at:// URI) that may have no labels. */
export async function hideSubject(input: string, note = ""): Promise<OverrideResult> {
  const user = await getCurrentUser();
  if (!user || !(await isAdmin(user.did))) return { ok: false, message: "Only admins can do that." };
  const text = typeof input === "string" ? input.trim() : "";
  if (labelSubject(text)) return changeOverride(text, "hide", note);
  const handle = text.replace(/^@/, "");
  const actor = /^[a-z0-9.-]{3,253}$/i.test(handle) ? await resolveActor(handle).catch(() => null) : null;
  if (!actor) return { ok: false, message: "Enter a handle, a DID, or an at:// address with a DID in it." };
  return changeOverride(actor.did, "hide", note);
}
