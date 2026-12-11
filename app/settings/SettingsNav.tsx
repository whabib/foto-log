"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** The Settings pages. */
export default function SettingsNav() {
  const pathname = usePathname();
  const pages = [
    { href: "/settings", label: "Profile" },
    { href: "/settings/customize", label: "Member Page Customization" },
    { href: "/settings/notifications", label: "Notifications" },
    { href: "/settings/group", label: "Group Management" },
    { href: "/settings/delete", label: "Delete Account" },
  ];
  return (
    <nav className="settings-nav" aria-label="Settings">
      <ul>
        {pages.map((p) => (
          <li key={p.href}>
            <Link href={p.href} aria-current={pathname === p.href ? "page" : undefined}>
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
