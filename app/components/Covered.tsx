"use client";

import { type ReactNode, useState } from "react";

/**
 * Covers content that a moderation label marks as sensitive: a blurred
 * photo, or a collapsed guestbook entry, with the reason and a button to
 * see it anyway.
 */
export default function Covered({
  reason,
  what,
  children,
  kind = "photo",
}: {
  reason: string;
  /** "photo" or "comment", for the button and the notice. */
  what?: string;
  children: ReactNode;
  kind?: "photo" | "entry";
}) {
  const [shown, setShown] = useState(false);
  if (shown) return <>{children}</>;
  const label = what ?? (kind === "photo" ? "photo" : "comment");
  if (kind === "entry") {
    return (
      <p className="covered-entry">
        Bluesky&apos;s moderators labeled this {label} as {reason}.{" "}
        <button type="button" className="link-button" onClick={() => setShown(true)}>
          Show {label}
        </button>
      </p>
    );
  }
  return (
    <div className="covered">
      <div className="covered-media" aria-hidden="true">
        {children}
      </div>
      <div className="covered-notice">
        <p>Bluesky&apos;s moderators labeled this {label} as {reason}.</p>
        <button type="button" onClick={() => setShown(true)}>
          Show {label}
        </button>
      </div>
    </div>
  );
}
