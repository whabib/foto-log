"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * "Upload your photo of the day!" in the header, shown only once we know the
 * signed-in member hasn't posted today in their own time zone. Checks again
 * on each navigation until they have, so it goes away after posting. The
 * header outlives navigations, so a tab left open overnight checks again on
 * the new day, when it's navigated or comes back into view.
 */
export default function UploadPrompt() {
  const pathname = usePathname();
  const [due, setDue] = useState(false);
  // Local days (Date.toDateString): the last one checked, and that day if it has a photo.
  const checkedOn = useRef<string | null>(null);
  const postedOn = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      const today = new Date().toDateString();
      if (postedOn.current === today) return;
      checkedOn.current = today;
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      fetch(`/api/photos/today?tz=${encodeURIComponent(timeZone)}`)
        .then(async (r) => (r.ok ? r.json() : null))
        .then((d: { path?: string | null } | null) => {
          if (cancelled) return;
          postedOn.current = d?.path ? today : null;
          // An error or unknown answer hides the link rather than nagging, until the next check.
          setDue(d !== null && !d.path);
        })
        .catch(() => !cancelled && setDue(false));
    };
    const onReturn = () => {
      if (document.visibilityState === "visible" && checkedOn.current !== new Date().toDateString()) check();
    };
    check();
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [pathname]);

  if (!due || pathname === "/post") return null;
  return (
    <Link href="/post" className="upload-prompt">
      Upload your photo of the day!
    </Link>
  );
}
