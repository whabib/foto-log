import type { Metadata } from "next";
import Link from "next/link";
import { isClosed } from "@/lib/account-delete-server";
import { resolveActor } from "@/lib/identity";
import { asPdsDeleteFailure, pdsDeleteFailureMessage } from "@/lib/pds-account-delete";
import { pendingPdsDeleteDid } from "@/lib/pds-account-delete-server";
import RetryPdsDeleteForm from "./RetryPdsDeleteForm";

export const metadata: Metadata = { title: "Your Fotolog was deleted · Fotolog" };

/** Where a member lands after deleting their foto-log (and maybe their pds.foto-log.com account). */
export default async function GoodbyePage({ searchParams }: PageProps<"/goodbye">) {
  const { kept, account, reason } = await searchParams;
  if (account === "deleted") {
    return (
      <main className="login welcome">
        <h1>Your account was deleted</h1>
        <p>
          Your Fotolog and your foto-log.com account are gone, with everything in them. Thanks for being part of
          Fotolog. You&apos;re welcome back any time with a new account.
        </p>
        <Link href="/" className="welcome-continue">
          Go to Fotolog
        </Link>
      </main>
    );
  }
  const pending = account === "failed" ? await pendingPdsDeleteDid() : null;
  // Signing in again reopens the foto-log; then only Settings → Delete can delete the account.
  if (pending && (await isClosed(pending))) {
    const failure = asPdsDeleteFailure(reason) ?? "other";
    const handle = (await resolveActor(pending).catch(() => null))?.handle ?? null;
    return (
      <main className="login welcome delete-account">
        <h1>Your Fotolog was deleted, but your account wasn&apos;t</h1>
        <p>
          Your Fotolog is gone, but your foto-log.com account{handle ? ` (@${handle})` : ""} couldn&apos;t be deleted:{" "}
          {pdsDeleteFailureMessage(failure)} It still works on Bluesky and other apps.
        </p>
        <p>To delete it now, enter your password and a code from your email again.</p>
        <RetryPdsDeleteForm />
      </main>
    );
  }
  return (
    <main className="login welcome">
      <h1>Your Fotolog was deleted</h1>
      {kept === "1" ? (
        <p>
          Your photos and friends are still in your repository on Bluesky (or wherever your account is hosted). If you
          sign in again, they&apos;ll be back on a new Fotolog.
        </p>
      ) : account === "failed" ? (
        <p>
          Your foto-log.com account couldn&apos;t be deleted, and it still works on Bluesky and other apps. To delete
          it, sign in to Bluesky with it and go to Settings → Account → Delete my account.
        </p>
      ) : (
        <p>Thanks for being part of Fotolog. You&apos;re welcome back any time.</p>
      )}
      <Link href="/" className="welcome-continue">
        Go to Fotolog
      </Link>
    </main>
  );
}
