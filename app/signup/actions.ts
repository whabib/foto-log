"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser, hasRoomForAccount } from "@/lib/auth";
import { type SignupInputErrors, signupInputErrors } from "@/lib/signup";
import { rememberPendingSignup, sendFirstConfirmation } from "@/lib/signup-confirm-server";
import { allowSignupAttempt, checkSignupHandle, clientKey, createPdsAccount, type HandleCheck } from "@/lib/signup-server";

export type SignUpState =
  | { status: "idle" }
  | { status: "error"; message?: string; errors: SignupInputErrors; values: { handle: string; email: string } };

/** Live check of a wanted handle, as it's typed. */
export async function checkHandle(input: string): Promise<HandleCheck> {
  return checkSignupHandle(String(input));
}

async function clientIp(): Promise<string> {
  const h = await headers();
  // Behind the load balancer, the client's address is the first entry.
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

/**
 * Creates the account on pds.foto-log.com, has the PDS email a confirmation
 * code, and sends the person to /signup/confirm. Signing in to foto-log
 * waits until the email is confirmed.
 */
export async function signUp(_prev: SignUpState, form: FormData): Promise<SignUpState> {
  const handle = String(form.get("handle") ?? "").trim();
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  const confirm = String(form.get("confirm") ?? "");
  const values = { handle, email };

  const errors = signupInputErrors(email, password, confirm);
  if (Object.keys(errors).length > 0) return { status: "error", errors, values };
  if ((await getCurrentUser()) && !(await hasRoomForAccount())) redirect("/accounts?error=full");
  if (!(await allowSignupAttempt(clientKey(await clientIp())))) {
    return { status: "error", message: "Too many sign-up attempts. Please try again in an hour.", errors: {}, values };
  }

  const result = await createPdsAccount({ label: handle, email, password });
  if (!result.ok) {
    return result.reason === "invalid"
      ? { status: "error", errors: result.errors, values }
      : { status: "error", message: result.message, errors: {}, values };
  }

  // If this email doesn't go out, /signup/confirm offers to send it again.
  await sendFirstConfirmation(result.did, result.accessJwt).catch(() => null);
  await rememberPendingSignup(result.did);
  redirect("/signup/confirm");
}
