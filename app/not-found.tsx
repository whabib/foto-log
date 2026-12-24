import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found · Fotolog" };

/** 404: an unknown URL, or a page that called notFound() (an unknown member, a date with no photo). */
export default function NotFound() {
  return (
    <main className="login welcome">
      <h1>We couldn&apos;t find that page</h1>
      <p>The link may be mistyped, or the photo or fotolog it pointed to may have been deleted or moved.</p>
      <Link href="/" className="welcome-continue">
        Go to Fotolog
      </Link>
    </main>
  );
}
