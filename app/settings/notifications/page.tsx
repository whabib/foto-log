import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { resolveActor } from "@/lib/identity";
import { getNotificationSettings } from "@/lib/notify/channels-server";
import { FOTO_LOG_PDS_URL } from "@/lib/pds-handles-server";
import { pdsAccountEmail } from "@/lib/pds-email-server";
import { ChannelSettings, PreferenceTable } from "./NotificationForms";

export const metadata: Metadata = { title: "Notifications · Settings · Foto-log" };

/** Settings' Notifications page: where notifications go, then which ones to get. */
export default async function NotificationsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const settings = await getNotificationSettings(user.did);
  // With no email set yet, suggest the account's own address, if its server shares it.
  const suggestion = settings.channels.email ? null : await emailSuggestion(user.did);
  // A confirmed channel keeps its checkboxes while it's paused (STOP, a bounce), so saving doesn't lose them.
  const verified = {
    email: settings.channels.email?.verified === true,
    sms: settings.channels.sms?.verified === true,
  };

  return (
    <section className="settings-section notification-settings" aria-labelledby="notifications-heading">
      <h2 id="notifications-heading">Notifications</h2>
      <p className="muted">Get an email or a text when something happens on Foto-log. Everything is off until you turn it on.</p>

      <section className="notification-box" aria-labelledby="channels-heading">
        <h3 id="channels-heading">Where to send them</h3>
        {(["email", "sms"] as const).map((kind) => {
          const channel = settings.channels[kind] ?? null;
          // Keyed by what's saved, so a change (a new address, a code sent, confirmed) starts the editor fresh.
          const key = channel ? `${kind}:${channel.address}:${channel.verified}:${channel.codePending}` : kind;
          return <ChannelSettings key={key} kind={kind} channel={channel} suggestion={kind === "email" ? suggestion : null} />;
        })}
      </section>

      <section className="notification-box" aria-labelledby="prefs-heading">
        <h3 id="prefs-heading">What to send</h3>
        <PreferenceTable prefs={settings.prefs} verified={verified} />
      </section>
    </section>
  );
}

/** The longest the optional prefill may hold up the page. */
const SUGGESTION_DEADLINE_MS = 3000;

/**
 * The account's email from its PDS, and what to call that account, or null.
 * Both lookups run under one deadline, so a slow PDS or DID resolution
 * can't hold the page up: the field is just left empty.
 */
async function emailSuggestion(did: string): Promise<{ address: string; from: string } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SUGGESTION_DEADLINE_MS);
  });
  const lookup = (async () => {
    const [address, actor] = await Promise.all([pdsAccountEmail(did), resolveActor(did).catch(() => null)]);
    if (!address) return null;
    const origin = actor?.pds.origin;
    const from =
      origin === FOTO_LOG_PDS_URL
        ? "foto-log.com"
        : origin && /(^|\.)(bsky\.social|bsky\.network)$/.test(new URL(origin).hostname)
          ? "Bluesky"
          : "AT Protocol";
    return { address, from };
  })().catch(() => null);
  try {
    return await Promise.race([lookup, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
