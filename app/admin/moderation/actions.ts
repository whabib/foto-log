"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/admin-server";
import { getCurrentUser } from "@/lib/auth";
import { forgetBlobAccess } from "@/lib/blob-proxy-server";
import { looksLikeName } from "@/lib/fotolog-name";
import { didForName } from "@/lib/fotolog-name-server";
import { parseHideTarget } from "@/lib/hide-target";
import { type Actor, resolveActor } from "@/lib/identity";
import { labelSubject } from "@/lib/moderation";
import { clearOverride, setOverride } from "@/lib/moderation-server";
import { log } from "@/lib/log";
import { fetchPhoto } from "@/lib/photos/server";

export type OverrideChange = "show" | "hide" | "clear";
export type OverrideResult = { ok: true } | { ok: false; message: string };

const NOTE_MAX = 300;
const HIDE_HELP = "Paste a link to a fotolog, photo or Bluesky post, or enter an @name, DID or at:// address.";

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

/**
 * Admins only: hides what `input` names (see parseHideTarget), whether or
 * not it has labels: an account, a photo or a post.
 */
export async function hideSubject(input: string, note = ""): Promise<OverrideResult> {
  const user = await getCurrentUser();
  if (!user || !(await isAdmin(user.did))) return { ok: false, message: "Only admins can do that." };
  const target = typeof input === "string" ? parseHideTarget(input) : null;
  if (!target) return { ok: false, message: HIDE_HELP };
  const found = await findActor(target.actor);
  if (!found) return { ok: false, message: "We couldn't find that account." };
  if (target.kind === "account") return changeOverride(found.did, "hide", note);
  const uri = `at://${found.did}/${target.collection}/${target.rkey}`;
  if (target.photoLink && !(found.actor && (await fetchPhoto(found.actor, target.rkey)))) {
    return { ok: false, message: `We couldn't find that photo. To hide it anyway, use ${uri}` };
  }
  return changeOverride(uri, "hide", note);
}

/** The account for a DID, handle or Fotolog name. A DID counts even if it can't be resolved now. */
async function findActor(id: string): Promise<{ did: string; actor: Actor | null } | null> {
  try {
    const did = id.startsWith("did:") ? id : looksLikeName(id) ? await didForName(id) : null;
    const actor = did || !looksLikeName(id) ? await resolveActor(did ?? id) : null;
    if (actor) return { did: actor.did, actor };
    return did ? { did, actor: null } : null;
  } catch (err) {
    log.warn("Couldn't resolve an account to hide", { id, err });
    return id.startsWith("did:") ? { did: id, actor: null } : null;
  }
}
