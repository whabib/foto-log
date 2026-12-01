"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser, hasRoomForAccount } from "@/lib/auth";
import { log } from "@/lib/log";
import { startSignIn } from "@/lib/oauth/client";
import { type SignupInputErrors, signupInputErrors } from "@/lib/signup";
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
 * Creates the account on pds.foto-log.com, then signs the new member in
 * through OAuth with their handle filled in, so they land on /welcome.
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

  let url: URL;
  try {
    url = await startSignIn(result.handle);
  } catch (err) {
    log.warn("Sign-in after sign-up could not start", { handle: result.handle, err });
    redirect(`/login?error=failed`);
  }
  redirect(url.toString());
}
