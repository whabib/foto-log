import type { Metadata } from "next";
import Link from "next/link";
import { signupStatus } from "@/lib/signup-server";
import SignupForm from "./SignupForm";

export const metadata: Metadata = { title: "Sign up · foto-log" };

export const dynamic = "force-dynamic";

/** Sign-up: a new account on foto-log's own server, pds.foto-log.com. */
export default async function SignUpPage() {
  const { gate } = await signupStatus();
  return (
    <main className="login">
      <h1>Start your fotolog</h1>
      <p className="muted">
        Your account lives on foto-log&rsquo;s own server, with a handle like <strong>yourname.foto-log.com</strong>,
        and your page is foto-log.com/@yourname. It&rsquo;s an AT Protocol account, so it also works on Bluesky
        and other apps.
      </p>
      {gate.open ? (
        <SignupForm />
      ) : (
        <p className="error" role="status">
          {gate.reason === "closed"
            ? "New foto-log accounts are closed right now. Please check back later."
            : "Today's new foto-log accounts are all taken. Please try again tomorrow."}{" "}
          You can still join foto-log now with a Bluesky account: <Link href="/login">sign in</Link>.
        </p>
      )}
      <p className="hint">
        Already on Bluesky or another AT Protocol service? <Link href="/login">Sign in</Link> with that account
        instead.
      </p>
    </main>
  );
}
