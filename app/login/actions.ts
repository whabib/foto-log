"use server";

import { redirect } from "next/navigation";
import { getCurrentUser, hasRoomForAccount, signOutOfBrowser } from "@/lib/auth";
import { clientIp } from "@/lib/client-ip-server";
import { startSignIn } from "@/lib/oauth/client";
import { log } from "@/lib/log";
import { takeRateLimit } from "@/lib/rate-limit-server";
import { signInTarget } from "@/lib/sign-in-server";

/** Bluesky's sign-in server, used when no handle is given. */
const BLUESKY_ENTRYWAY = "https://bsky.social";

export async function signIn(formData: FormData) {
  if (!(await takeRateLimit("signIn", await clientIp()))) redirect("/login?error=rate_limited");
  // A handle, a DID, or a member's Fotolog name (signed in as that member's DID).
  let raw: string | null;
  try {
    raw = await signInTarget(String(formData.get("handle") ?? ""));
  } catch (err) {
    log.warn("Couldn't look up a Fotolog name to sign in with", { err });
    redirect("/login?error=failed");
  }
  if (raw === null) redirect("/login?error=invalid_handle");
  // Signing in while signed in adds another account to this browser.
  const adding = (await getCurrentUser()) !== null;
  if (adding && !(await hasRoomForAccount())) redirect("/accounts?error=full");
  let url: URL;
  try {
    // Adding an account without a handle: ask Bluesky's server to show its
    // account picker. With a handle, the handle already picks the account.
    url = await startSignIn(raw || BLUESKY_ENTRYWAY, 0, { selectAccount: adding && !raw });
  } catch (err) {
    log.warn("Sign-in could not start", { input: raw, err });
    redirect(`/login?error=${raw ? "resolve_failed" : "failed"}`);
  }
  redirect(url.toString());
}

/**
 * Signs the current member in again, so they can grant permissions added
 * since they last signed in. Ends this session first; signing in again
 * makes a new one.
 */
export async function reauthorize() {
  const user = await getCurrentUser();
  await signOutOfBrowser(undefined, { switchToNext: false });
  if (!user) redirect("/login");
  let url: URL;
  try {
    url = await startSignIn(user.did);
  } catch (err) {
    log.warn("Re-authorization could not start", { did: user.did, err });
    redirect("/login?error=failed");
  }
  redirect(url.toString());
}
