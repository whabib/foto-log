"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/** The Settings pages. */
const pages = [
  { href: "/settings", label: "Profile" },
  { href: "/settings/customize", label: "Member Page Customization" },
  { href: "/settings/notifications", label: "Notifications" },
  { href: "/settings/group", label: "Group Management" },
  { href: "/settings/delete", label: "Delete Account" },
];

/**
 * The menu of Settings pages: a row of links where there's room, and on
 * narrow screens a menu button naming the current page that opens the list.
 * The menu is built on <details> so it works before scripts load; the script
 * closes it on an outside click, Escape, or navigation, like the account menu.
 */
export default function SettingsNav() {
  const pathname = usePathname();
  const ref = useRef<HTMLDetailsElement>(null);
  const current = pages.find((p) => p.href === pathname) ?? pages[0];

  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const close = (e: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        menu.open = false;
        menu.querySelector("summary")?.focus();
      } else if (!menu.contains(e.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  const links = pages.map((p) => (
    <li key={p.href}>
      <Link href={p.href} aria-current={pathname === p.href ? "page" : undefined}>
        {p.label}
      </Link>
    </li>
  ));

  return (
    <nav className="settings-nav" aria-label="Settings">
      <ul className="settings-nav-row">{links}</ul>
      <details ref={ref} className="settings-nav-menu">
        <summary>
          <span className="settings-nav-icon" aria-hidden="true" />
          <span className="settings-nav-current">{current.label}</span>
          <span className="caret" aria-hidden="true" />
        </summary>
        {/* Close after picking a page, even the one you're already on. */}
        <ul
          onClick={(e) => {
            if ((e.target as Element).closest("a") && ref.current) ref.current.open = false;
          }}
        >
          {links}
        </ul>
      </details>
    </nav>
  );
}
