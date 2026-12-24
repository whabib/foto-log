"use client";

import Link from "next/link";
import { useEffect } from "react";

/** 500 for a page under the root layout: the header still shows, and Try again re-renders the page. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <main className="login welcome">
      <title>Something went wrong · Fotolog</title>
      <h1>Something went wrong</h1>
      <p>Sorry, this page didn&apos;t load. It&apos;s usually temporary, so try again in a moment.</p>
      {digest && <p className="hint">Error code: {digest}</p>}
      <div className="error-actions">
        <button type="button" className="welcome-continue" onClick={() => retry()}>
          Try again
        </button>
        <Link href="/" className="login-secondary">
          Go to Fotolog
        </Link>
      </div>
    </main>
  );
}
