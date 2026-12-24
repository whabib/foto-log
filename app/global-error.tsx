"use client";

import { useEffect } from "react";
import "./globals.css";

/** 500 when the root layout itself fails: this replaces the whole document, so there's no header. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <html lang="en">
      <body>
        <title>Something went wrong · Fotolog</title>
        <main className="login welcome">
          <h1>Something went wrong</h1>
          <p>Sorry, Fotolog didn&apos;t load. It&apos;s usually temporary, so try again in a moment.</p>
          {digest && <p className="hint">Error code: {digest}</p>}
          <div className="error-actions">
            <button type="button" className="welcome-continue" onClick={() => retry()}>
              Try again
            </button>
            {/* A plain link, so it's a full page load in case the client app is what broke. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className="login-secondary">
              Go to Fotolog
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
