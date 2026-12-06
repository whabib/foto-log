import type { Metadata } from "next";
import Link from "next/link";
import { pendingSignup, pendingSignupDid } from "@/lib/signup-confirm-server";
import { continueSignIn } from "./actions";
import ConfirmForm from "./ConfirmForm";

export const metadata: Metadata = { title: "Confirm your email · foto-log" };

export const dynamic = "force-dynamic";

const deadlineFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "America/New_York",
});

/**
 * After sign-up, and whenever an unconfirmed foto-log.com account tries to
 * sign in: enter the code the PDS emailed, then go on to sign in.
 */
export default async function ConfirmEmailPage() {
  const did = await pendingSignupDid();
  const signup = did ? await pendingSignup(did) : null;

  if (!signup) {
    return (
      <main className="login">
        <h1>Confirm your email</h1>
        <p>
          To finish confirming your email, <Link href="/login">sign in</Link> with your <em>name</em>.foto-log.com
          account. We&rsquo;ll bring you back here.
        </p>
      </main>
    );
  }

  if (signup.confirmed) {
    return (
      <main className="login">
        <h1>Your email is confirmed</h1>
        <p>Thanks! Sign in to start your fotolog.</p>
        <form action={continueSignIn} className="login-form">
          <button type="submit">Sign in as {signup.handle}</button>
        </form>
      </main>
    );
  }

  return (
    <main className="login">
      <h1>Check your email</h1>
      <p>
        Your account <strong>{signup.handle}</strong> is almost ready. We sent a confirmation code to{" "}
        {signup.email ? <strong>{signup.email}</strong> : "your email address"} from no-reply@foto-log.com. Enter it
        below to carry on.
      </p>
      <ConfirmForm email={signup.email} />
      <p className="hint">
        If the email isn&rsquo;t confirmed by {deadlineFormat.format(signup.deadline)}, the account is deleted and the
        name <strong>{signup.handle}</strong> is free for someone else.
      </p>
    </main>
  );
}
