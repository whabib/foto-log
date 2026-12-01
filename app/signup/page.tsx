import type { Metadata } from "next";
import Link from "next/link";
import { signUp } from "./actions";

export const metadata: Metadata = { title: "Sign up · foto-log" };

/** Sign-up: a new account on foto-log's own server, pds.foto-log.com. */
export default async function SignUpPage({ searchParams }: PageProps<"/signup">) {
  const { error } = await searchParams;
  return (
    <main className="login">
      <h1>Start your fotolog</h1>
      <p className="muted">
        Your account lives on foto-log&rsquo;s own server, with a handle like <strong>yourname.foto-log.com</strong>,
        and your page is foto-log.com/@yourname. It&rsquo;s an AT Protocol account, so it also works on Bluesky
        and other apps.
      </p>
      <p className="muted">
        Sign-up is by invitation for now. The next page asks for your invite code, an email address and a
        password.
      </p>
      {error && (
        <p className="error" role="alert">
          Something went wrong starting sign-up. Please try again.
        </p>
      )}
      <form action={signUp} className="login-form">
        <button type="submit">Create your foto-log account</button>
      </form>
      <p className="hint">
        Already on Bluesky or another AT Protocol service? <Link href="/login">Sign in</Link> with that account
        instead.
      </p>
    </main>
  );
}
