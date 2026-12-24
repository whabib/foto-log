import Link from "next/link";
import { displayName } from "@/lib/photos/urls";
import type { Member } from "@/lib/member-resolve-server";

/** In place of a fotolog that a moderation label (or an admin) removed. */
export default function RemovedFotolog({ owner }: { owner: Member }) {
  return (
    <main className="login welcome">
      <h1>This fotolog isn&apos;t available</h1>
      <p>
        {displayName(owner)}&apos;s fotolog was removed from Fotolog because Bluesky&apos;s moderators took action on the
        account.
      </p>
      <Link href="/" className="welcome-continue">
        Go to Fotolog
      </Link>
    </main>
  );
}
