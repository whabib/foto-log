import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getNotificationSettings } from "@/lib/notify/channels-server";
import { ChannelSettings, PreferenceTable } from "./NotificationForms";

export const metadata: Metadata = { title: "Notifications · Settings · Foto-log" };

/** Settings' Notifications page: where notifications go, then which ones to get. */
export default async function NotificationsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const settings = await getNotificationSettings(user.did);
  // A confirmed channel keeps its checkboxes while it's paused (STOP, a bounce), so saving doesn't lose them.
  const verified = {
    email: settings.channels.email?.verified === true,
    sms: settings.channels.sms?.verified === true,
  };

  return (
    <section className="settings-section notification-settings" aria-labelledby="notifications-heading">
      <h2 id="notifications-heading">Notifications</h2>
      <p className="muted">Get an email or a text when something happens on Foto-log. Everything is off until you turn it on.</p>

      <h3>Where to send them</h3>
      {(["email", "sms"] as const).map((kind) => {
        const channel = settings.channels[kind] ?? null;
        // Keyed by what's saved, so a change (a new address, a code sent, confirmed) starts the editor fresh.
        const key = channel ? `${kind}:${channel.address}:${channel.verified}:${channel.codePending}` : kind;
        return <ChannelSettings key={key} kind={kind} channel={channel} />;
      })}

      <h3>What to send</h3>
      <PreferenceTable prefs={settings.prefs} verified={verified} />
    </section>
  );
}
