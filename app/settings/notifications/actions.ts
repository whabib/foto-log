"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { log } from "@/lib/log";
import { confirmChannelCode, removeChannel, sendChannelCode, setPreferences } from "@/lib/notify/channels-server";
import { type Channel, isChannel } from "@/lib/notify/kinds";

export type ChannelFormState = { status: "idle" } | { status: "error" | "done"; message: string };

const SIGN_IN: ChannelFormState = { status: "error", message: "Please sign in again." };
const TRY_AGAIN: ChannelFormState = { status: "error", message: "Something went wrong. Please try again in a minute." };

function channelOf(form: FormData): Channel | null {
  const kind = form.get("kind");
  return isChannel(kind) ? kind : null;
}

/** Sends a confirmation code to the address or number in the form. */
export async function sendCodeAction(_prev: ChannelFormState, form: FormData): Promise<ChannelFormState> {
  const user = await getCurrentUser();
  if (!user) return SIGN_IN;
  const kind = channelOf(form);
  if (!kind) return TRY_AGAIN;
  try {
    const r = await sendChannelCode(user.did, kind, String(form.get("address") ?? "").slice(0, 300));
    if (!r.ok) return { status: "error", message: r.message };
  } catch (err) {
    log.error("Sending a notification code failed", { did: user.did, kind, err });
    return TRY_AGAIN;
  }
  revalidatePath("/settings/notifications");
  return {
    status: "done",
    message: kind === "email" ? "We sent a code. It may take a minute to arrive." : "We texted you a code.",
  };
}

/** Checks the code the member entered. */
export async function confirmCodeAction(_prev: ChannelFormState, form: FormData): Promise<ChannelFormState> {
  const user = await getCurrentUser();
  if (!user) return SIGN_IN;
  const kind = channelOf(form);
  if (!kind) return TRY_AGAIN;
  try {
    const r = await confirmChannelCode(user.did, kind, String(form.get("code") ?? "").slice(0, 20));
    if (!r.ok) return { status: "error", message: r.message };
  } catch (err) {
    log.error("Confirming a notification code failed", { did: user.did, kind, err });
    return TRY_AGAIN;
  }
  revalidatePath("/settings/notifications");
  return { status: "done", message: "Confirmed." };
}

/** Removes the member's email address or number, and the notifications that used it. */
export async function removeChannelAction(kind: Channel): Promise<ChannelFormState> {
  const user = await getCurrentUser();
  if (!user) return SIGN_IN;
  if (!isChannel(kind)) return TRY_AGAIN;
  try {
    await removeChannel(user.did, kind);
  } catch (err) {
    log.error("Removing a notification channel failed", { did: user.did, kind, err });
    return TRY_AGAIN;
  }
  revalidatePath("/settings/notifications");
  return { status: "done", message: "Removed." };
}

/** Saves which notifications go where, from the table's checkboxes. */
export async function savePreferencesAction(_prev: ChannelFormState, form: FormData): Promise<ChannelFormState> {
  const user = await getCurrentUser();
  if (!user) return SIGN_IN;
  try {
    await setPreferences(user.did, form.getAll("pref").map(String).slice(0, 20));
  } catch (err) {
    log.error("Saving notification preferences failed", { did: user.did, err });
    return TRY_AGAIN;
  }
  revalidatePath("/settings/notifications");
  return { status: "done", message: "Saved." };
}
