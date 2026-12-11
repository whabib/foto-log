import type { Metadata } from "next";
import Link from "next/link";
import { isEventType } from "@/lib/notify/kinds";
import { readToken } from "@/lib/notify/links-server";
import { UNSUBSCRIBE_LABELS } from "@/lib/notify/messages";

export const metadata: Metadata = { title: "Unsubscribe · Foto-log" };

/** Where a notification email's unsubscribe link goes: asks, then turns that email off. */
export default async function UnsubscribePage({ searchParams }: PageProps<"/unsubscribe">) {
  const { t, done } = await searchParams;
  if (typeof done === "string" && isEventType(done)) {
    return (
      <main className="faq-page">
        <h1>Unsubscribed</h1>
        <p>We won&apos;t send you {UNSUBSCRIBE_LABELS[done]} anymore.</p>
        <p>
          You can change all your notifications in <Link href="/settings/notifications">Settings</Link>.
        </p>
      </main>
    );
  }
  const token = typeof t === "string" ? t : null;
  const target = readToken(token);
  if (!token || !target || target.channel !== "email") {
    return (
      <main className="faq-page">
        <h1>Unsubscribe</h1>
        <p>That unsubscribe link isn&apos;t valid. You can turn notifications off in <Link href="/settings/notifications">Settings</Link>.</p>
      </main>
    );
  }
  return (
    <main className="faq-page">
      <h1>Unsubscribe</h1>
      <p>Stop sending {UNSUBSCRIBE_LABELS[target.event]}?</p>
      <form method="post" action={`/api/notify/unsubscribe?t=${encodeURIComponent(token)}`} className="settings-form">
        <button type="submit">Unsubscribe</button>
      </form>
      <p className="muted">
        Or change all your notifications in <Link href="/settings/notifications">Settings</Link>.
      </p>
    </main>
  );
}
