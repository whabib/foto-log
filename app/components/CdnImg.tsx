"use client";

import { type ComponentProps, useEffect, useRef, useState } from "react";
import { fallbackImageUrl } from "@/lib/photos/urls";

/**
 * An <img> for an image built by imageUrl or thumbnailUrl that switches,
 * once, to the other copy (Bluesky's CDN or ours, see fallbackImageUrl) if
 * it fails to load. Other URLs render as a plain <img>. Rendered on the server like any <img>; the check after hydration
 * catches images that failed before React was listening.
 */
export default function CdnImg({ src, onError, ...props }: ComponentProps<"img"> & { src: string }) {
  // The src that failed; a new src (another photo) starts from its first copy again.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const ref = useRef<HTMLImageElement>(null);
  const fallback = fallbackImageUrl(src);
  const current = failedSrc === src && fallback ? fallback : src;

  useEffect(() => {
    const img = ref.current;
    // Finished loading with nothing to show: it failed before hydration.
    if (fallback && img && img.complete && img.naturalWidth === 0 && img.getAttribute("src") === src) setFailedSrc(src);
  }, [src, fallback]);

  return (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img
      {...props}
      ref={ref}
      src={current}
      onError={(e) => {
        // Only from the first copy, so a failing fallback can't loop.
        if (current === src) setFailedSrc(src);
        onError?.(e);
      }}
    />
  );
}
