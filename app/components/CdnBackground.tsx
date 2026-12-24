"use client";

import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { fallbackImageUrl } from "@/lib/photos/urls";

/**
 * A <div> with an image built by imageUrl as its background (a member's
 * wallpaper) that switches, once, to the other copy (see fallbackImageUrl)
 * if it doesn't load. CSS backgrounds have no error event, so the image is also
 * loaded in a probe <img>, which the browser serves from the same request.
 */
export default function CdnBackground({
  url,
  className,
  style,
  role,
  "aria-label": ariaLabel,
  children,
}: {
  url: string | null;
  className?: string;
  style?: CSSProperties;
  role?: string;
  "aria-label"?: string;
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!url || !fallbackImageUrl(url)) return;
    let live = true;
    const probe = new Image();
    probe.onerror = () => {
      if (live) setFailed(url);
    };
    probe.src = url;
    return () => {
      live = false;
      probe.onerror = null;
    };
  }, [url]);

  const shown = url && failed === url ? (fallbackImageUrl(url) ?? url) : url;
  // The URL is built from a DID and a CID, neither of which can contain quotes.
  return (
    <div
      className={className}
      role={role}
      aria-label={ariaLabel}
      style={shown ? { ...style, backgroundImage: `url("${shown}")` } : style}
    >
      {children}
    </div>
  );
}
