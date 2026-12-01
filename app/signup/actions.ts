"use server";

import { redirect } from "next/navigation";
import { getCurrentUser, hasRoomForAccount } from "@/lib/auth";
import { log } from "@/lib/log";
import { startSignIn } from "@/lib/oauth/client";
import { FOTO_LOG_PDS_URL } from "@/lib/pds-handles-server";

/** Sends the browser to pds.foto-log.com's create-account form (OAuth prompt=create). */
export async function signUp() {
  // Signed in already: the new account is added alongside the others.
  if ((await getCurrentUser()) && !(await hasRoomForAccount())) redirect("/accounts?error=full");
  let url: URL;
  try {
    url = await startSignIn(FOTO_LOG_PDS_URL, 0, { create: true });
  } catch (err) {
    log.warn("Sign-up could not start", { err });
    redirect("/signup?error=failed");
  }
  redirect(url.toString());
}
