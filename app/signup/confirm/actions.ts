"use server";

import { redirect } from "next/navigation";
import { clientIp } from "@/lib/client-ip-server";
import { log } from "@/lib/log";
import { startSignIn } from "@/lib/oauth/client";
import { takeRateLimit } from "@/lib/rate-limit-server";
import {
  changeSignupEmail,
  confirmSignupEmail,
  forgetPendingSignup,
  pendingSignup,
  pendingSignupDid,
  resendConfirmation,
} from "@/lib/signup-confirm-server";

export type ConfirmFormState = { status: "idle" } | { status: "error" | "sent"; message: string };

const NO_SIGNUP: ConfirmFormState = {
  status: "error",
  message: "We couldn't tell which account this is. Sign in with your foto-log.com name to carry on.",
};

/** Signs the newly confirmed account in through OAuth, with its handle filled in, so it lands on /welcome. */
async function continueAs(did: string): Promise<never> {
  // Starting OAuth counts against the same limit as /login. Checked before the pending sign-up is forgotten,
  // so someone over the limit can come back and continue.
  if (!(await takeRateLimit("signIn", await clientIp()))) redirect("/login?error=rate_limited");
  const signup = await pendingSignup(did);
  await forgetPendingSignup();
  if (!signup) redirect("/login");
  let url: URL;
  try {
    url = await startSignIn(signup.handle);
  } catch (err) {
    log.warn("Sign-in after confirming an email could not start", { did, err });
    redirect("/login?error=failed");
  }
  redirect(url.toString());
}

/** Checks the code from the email; on success, goes on to sign in. */
export async function confirmCode(_prev: ConfirmFormState, form: FormData): Promise<ConfirmFormState> {
  const did = await pendingSignupDid();
  if (!did) return NO_SIGNUP;
  const r = await confirmSignupEmail(did, String(form.get("code") ?? ""));
  if (!r.ok) return { status: "error", message: r.message };
  return continueAs(did);
}

/** Sends another code to the same address. */
export async function resendCode(): Promise<ConfirmFormState> {
  const did = await pendingSignupDid();
  if (!did) return NO_SIGNUP;
  const r = await resendConfirmation(did);
  return r.ok ? { status: "sent", message: "We sent a new code. It may take a minute to arrive." } : { status: "error", message: r.message };
}

/** Fixes a mistyped address and sends a code to the new one. */
export async function changeEmail(_prev: ConfirmFormState, form: FormData): Promise<ConfirmFormState> {
  const did = await pendingSignupDid();
  if (!did) return NO_SIGNUP;
  const r = await changeSignupEmail(did, String(form.get("email") ?? ""));
  return r.ok ? { status: "sent", message: "We changed your email and sent a code to the new address." } : { status: "error", message: r.message };
}

/** For an account whose email is already confirmed: on to sign-in. */
export async function continueSignIn(): Promise<void> {
  const did = await pendingSignupDid();
  if (!did) redirect("/login");
  await continueAs(did);
}
