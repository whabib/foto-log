import Link from "next/link";
import type { ReactNode } from "react";

const TABS = [
  { key: "members", href: "/admin", label: "Members" },
  { key: "reports", href: "/admin/reports", label: "Reports" },
  { key: "moderation", href: "/admin/moderation", label: "Moderation" },
] as const;

/**
 * The frame of the admin tool: its heading and tabs, around one tab's
 * content. Each tab is its own page, so it can be linked to and only loads
 * its own data. Pages check for an admin before rendering it.
 */
export default function AdminShell({ tab, children }: { tab: (typeof TABS)[number]["key"]; children: ReactNode }) {
  return (
    <main className="admin-page">
      <h1>Admin</h1>
      <nav className="admin-tabs" aria-label="Admin">
        <ul>
          {TABS.map((t) => (
            <li key={t.key}>
              <Link href={t.href} aria-current={t.key === tab ? "page" : undefined}>
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {children}
    </main>
  );
}
