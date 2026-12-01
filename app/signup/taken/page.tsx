import type { Metadata } from "next";
import Link from "next/link";
import { looksLikeName } from "@/lib/fotolog-name";

export const metadata: Metadata = { title: "Choose another handle · foto-log" };

/**
 * Where a name.foto-log.com account lands when `name` is already another
 * member's Fotolog name. It isn't signed in until it changes its handle.
 */
export default async function HandleTakenPage({ searchParams }: PageProps<"/signup/taken">) {
  const { name } = await searchParams;
  const shown = typeof name === "string" && looksLikeName(name) ? name : null;
  return (
    <main className="login">
      <h1>Choose another handle</h1>
      <p>
        {shown ? (
          <>
            <strong>{shown}</strong> is already another member&rsquo;s name on foto-log
          </>
        ) : (
          <>That name is already another member&rsquo;s name on foto-log</>
        )}
        , so we can&rsquo;t sign you in with the handle <strong>{shown ?? "name"}.foto-log.com</strong>.
      </p>
      <p>
        Change your handle to another <em>name</em>.foto-log.com: in the Bluesky app, go to Settings → Account →
        Handle. Then <Link href="/login?add=1">sign in again</Link>.
      </p>
    </main>
  );
}
