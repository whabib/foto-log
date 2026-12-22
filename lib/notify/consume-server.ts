import "server-only";
import { and, count, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { getDb, withLock } from "@/lib/db";
import {
  bannedMember,
  fotologGroup,
  friendIndex,
  groupMember,
  member,
  notificationPref,
  notificationSent,
  photoIndex,
} from "@/lib/db/schema";
import { log } from "@/lib/log";
import { displayName, type MemberRef, memberPath, photoKeyPath } from "@/lib/photos/urls";
import { channelsOf, markSmsOptedOut } from "./channels-server";
import { absoluteUrl } from "./config-server";
import { didOfAtUri, eventKey, type NotifyEvent } from "./events";
import { type Channel, isChannel } from "./kinds";
import { settingsUrl, siteUrl, unsubscribeUrls } from "./links-server";
import { formatEmail, formatSms, type MessageInput } from "./messages";
import { type Candidate, type Delivery, planDeliveries, withinDailyLimit } from "./plan";
import { sendEmail, sendSms } from "./senders-server";

/*
 * The consumer: works out who should hear about an event, and tells them.
 * Called for each Pub/Sub push (app/api/notify/events), or in-process in
 * local dev. Safe to run twice for one event: notification_sent records
 * each send first, so a repeat sends nothing.
 */

/** A provider failed in a way worth retrying; the push endpoint answers non-2xx so Pub/Sub redelivers. */
export class RetryableNotifyError extends Error {}

/** How long notification_sent rows are kept. */
const SENT_RETENTION_DAYS = 30;

type Prepared = { recipients: string[]; exclude: string[]; message: MessageInput };

/** Member refs (DID, handle, shown Fotolog name) for links and names, from the member table. */
async function memberRefs(dids: string[]): Promise<Map<string, MemberRef>> {
  const db = await getDb();
  const rows = dids.length
    ? await db
        .select({ did: member.did, handle: member.handle, name: member.fotologName, show: member.showFotologName })
        .from(member)
        .where(inArray(member.did, [...new Set(dids)]))
    : [];
  return new Map(rows.map((r) => [r.did, { did: r.did, handle: r.handle, name: r.show ? r.name : null }]));
}

const refOr = (refs: Map<string, MemberRef>, did: string): MemberRef => refs.get(did) ?? { did, handle: null };

/** Recipients and the message for `event`, or null if nobody should hear about it. */
async function prepare(event: NotifyEvent): Promise<Prepared | null> {
  const db = await getDb();
  switch (event.type) {
    case "friend_photo": {
      // Groups aren't friends: a group's photos go out as group_photo.
      const [group] = await db.select({ did: fotologGroup.did }).from(fotologGroup).where(eq(fotologGroup.did, event.actorDid)).limit(1);
      if (group) return null;
      // Only photos still in the index: deleted ones, and non-members', notify nobody.
      const [photo] = await db
        .select({ rkey: photoIndex.rkey })
        .from(photoIndex)
        .where(and(eq(photoIndex.did, event.actorDid), eq(photoIndex.rkey, event.rkey)))
        .limit(1);
      if (!photo) return null;
      const rows = await db
        .select({ did: friendIndex.ownerDid })
        .from(friendIndex)
        .innerJoin(member, eq(member.did, friendIndex.ownerDid))
        .where(eq(friendIndex.subjectDid, event.actorDid));
      const refs = await memberRefs([event.actorDid]);
      const actor = refOr(refs, event.actorDid);
      return {
        recipients: rows.map((r) => r.did),
        exclude: [event.actorDid],
        message: { type: "friend_photo", actorName: displayName(actor), photoUrl: absoluteUrl(photoKeyPath(actor, event.rkey)) },
      };
    }
    case "group_photo": {
      const [photo] = await db
        .select({ rkey: photoIndex.rkey })
        .from(photoIndex)
        .where(and(eq(photoIndex.did, event.groupDid), eq(photoIndex.rkey, event.rkey)))
        .limit(1);
      if (!photo) return null;
      const rows = await db
        .select({ did: groupMember.memberDid })
        .from(groupMember)
        .where(and(eq(groupMember.groupDid, event.groupDid), eq(groupMember.status, "member")));
      const refs = await memberRefs([event.actorDid, event.groupDid]);
      const group = refOr(refs, event.groupDid);
      return {
        recipients: rows.map((r) => r.did),
        exclude: [event.actorDid, event.groupDid],
        message: {
          type: "group_photo",
          actorName: displayName(refOr(refs, event.actorDid)),
          groupName: displayName(group),
          photoUrl: absoluteUrl(photoKeyPath(group, event.rkey)),
        },
      };
    }
    case "comment_reply": {
      const parentAuthor = didOfAtUri(event.parentUri);
      if (!parentAuthor) return null;
      const [photo] = await db
        .select({ rkey: photoIndex.rkey })
        .from(photoIndex)
        .where(and(eq(photoIndex.did, event.ownerDid), eq(photoIndex.postRkey, event.postRkey)))
        .limit(1);
      const refs = await memberRefs([event.actorDid, event.ownerDid, parentAuthor]);
      // Only members are told; the guestbook's photo must still be a member's.
      if (!refs.has(parentAuthor) || !refs.has(event.ownerDid)) return null;
      const owner = refOr(refs, event.ownerDid);
      return {
        recipients: [parentAuthor],
        exclude: [event.actorDid],
        message: {
          type: "comment_reply",
          actorName: displayName(refOr(refs, event.actorDid)),
          photoUrl: absoluteUrl(photo ? photoKeyPath(owner, photo.rkey) : memberPath(owner)),
          text: event.text,
        },
      };
    }
    case "photo_comment": {
      const [photo] = await db
        .select({ rkey: photoIndex.rkey })
        .from(photoIndex)
        .where(and(eq(photoIndex.did, event.ownerDid), eq(photoIndex.postRkey, event.postRkey)))
        .limit(1);
      const refs = await memberRefs([event.actorDid, event.ownerDid]);
      if (!refs.has(event.ownerDid)) return null;
      const owner = refOr(refs, event.ownerDid);
      return {
        recipients: [event.ownerDid],
        exclude: [event.actorDid],
        message: {
          type: "photo_comment",
          actorName: displayName(refOr(refs, event.actorDid)),
          photoUrl: absoluteUrl(photo ? photoKeyPath(owner, photo.rkey) : memberPath(owner)),
          text: event.text,
        },
      };
    }
  }
}

/** The candidates among `dids` with their preferences for `type`, channels and bans. */
async function candidatesFor(type: NotifyEvent["type"], dids: string[]): Promise<Candidate[]> {
  if (dids.length === 0) return [];
  const db = await getDb();
  const prefs = await db
    .select({ did: notificationPref.did, channel: notificationPref.channel })
    .from(notificationPref)
    .where(and(eq(notificationPref.event, type), inArray(notificationPref.did, dids)));
  const wanting = [...new Set(prefs.map((p) => p.did))];
  if (wanting.length === 0) return [];
  const [channels, banned] = await Promise.all([
    channelsOf(wanting),
    db.select({ did: bannedMember.did }).from(bannedMember).where(inArray(bannedMember.did, wanting)),
  ]);
  const bannedSet = new Set(banned.map((b) => b.did));
  return wanting.map((did) => ({
    did,
    banned: bannedSet.has(did),
    wants: prefs.flatMap((p) => (p.did === did && isChannel(p.channel) ? [p.channel] : [])),
    channels: channels.filter((c) => c.did === did),
  }));
}

/** How many notifications `did` got on `channel` in the last 24 hours. */
async function sentToday(did: string, channel: Channel): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ n: count() })
    .from(notificationSent)
    .where(
      and(
        eq(notificationSent.recipientDid, did),
        eq(notificationSent.channel, channel),
        inArray(notificationSent.status, ["sending", "sent"]),
        gt(notificationSent.sentAt, sql`now() - interval '24 hours'`),
      ),
    );
  return row?.n ?? 0;
}

type Outcome = "sent" | "duplicate" | "dropped" | "failed" | "retry";

/**
 * How long a "sending" claim holds before another delivery may take it
 * over: longer than a send can take, so a live one isn't sent twice, but
 * a claim left by a crash (or a failed cleanup) is retried.
 */
const STALE_CLAIM_MINUTES = 15;

/**
 * Claims one send in notification_sent, or says why not. The daily-limit
 * count and the claim happen under one lock per recipient and channel, so
 * concurrent events can't both see room for the last one. A "sending" row
 * older than STALE_CLAIM_MINUTES is taken over; a newer one is still in
 * flight (or about to be retried), so the event is redelivered later
 * rather than acked as done.
 */
async function claim(key: string, d: Delivery): Promise<"claimed" | "duplicate" | "dropped" | "busy"> {
  const db = await getDb();
  return withLock(`notify-quota:${d.did}:${d.channel}`, async () => {
    const row = and(eq(notificationSent.eventKey, key), eq(notificationSent.recipientDid, d.did), eq(notificationSent.channel, d.channel));
    const [existing] = await db.select({ status: notificationSent.status, sentAt: notificationSent.sentAt }).from(notificationSent).where(row).limit(1);
    if (existing) {
      if (existing.status !== "sending") return "duplicate";
      const [taken] = await db
        .update(notificationSent)
        .set({ sentAt: sql`now()` })
        .where(and(row, eq(notificationSent.status, "sending"), lt(notificationSent.sentAt, sql`now() - make_interval(mins => ${STALE_CLAIM_MINUTES})`)))
        .returning({ key: notificationSent.eventKey });
      return taken ? "claimed" : "busy";
    }
    const within = withinDailyLimit(await sentToday(d.did, d.channel));
    await db
      .insert(notificationSent)
      .values({ eventKey: key, recipientDid: d.did, channel: d.channel, status: within ? "sending" : "dropped" })
      .onConflictDoNothing();
    return within ? "claimed" : "dropped";
  });
}

/** Sends one notification, once: claims its notification_sent row first, and gives it up if a retry is due. */
async function deliver(key: string, event: NotifyEvent, d: Delivery, message: MessageInput): Promise<Outcome> {
  const db = await getDb();
  const row = and(eq(notificationSent.eventKey, key), eq(notificationSent.recipientDid, d.did), eq(notificationSent.channel, d.channel));
  const claimed = await claim(key, d);
  if (claimed === "dropped") {
    log.info("Notification dropped: daily limit reached", { recipient: d.did, channel: d.channel, type: event.type });
    return "dropped";
  }
  if (claimed === "duplicate") return "duplicate";
  if (claimed === "busy") return "retry";

  let result;
  if (d.channel === "email") {
    const unsubscribe = unsubscribeUrls({ did: d.did, channel: "email", event: event.type });
    result = await sendEmail(d.address, formatEmail(message, { siteUrl: siteUrl(), settingsUrl: settingsUrl(), unsubscribeUrl: unsubscribe.page }), {
      unsubscribeUrl: unsubscribe.oneClick,
      idempotencyKey: `${key}/${d.did}`,
    });
  } else {
    result = await sendSms(d.address, formatSms(message));
  }

  if (result.ok) {
    await db.update(notificationSent).set({ status: "sent", providerId: result.providerId }).where(row);
    return "sent";
  }
  if (result.retryable) {
    // Let the redelivery try this one again. If this delete fails, the claim goes stale and is taken over.
    await db.delete(notificationSent).where(row);
    log.warn("Notification send failed; will retry", { recipient: d.did, channel: d.channel, type: event.type, error: result.error });
    return "retry";
  }
  await db.update(notificationSent).set({ status: "failed" }).where(row);
  if (result.optedOut) await markSmsOptedOut(d.did);
  log.warn("Notification send failed", { recipient: d.did, channel: d.channel, type: event.type, error: result.error });
  return "failed";
}

/**
 * Tells everyone who asked about `event`. Throws RetryableNotifyError if
 * a send should be tried again; the sends that went out aren't repeated.
 */
export async function handleEvent(event: NotifyEvent): Promise<Record<Outcome, number>> {
  const outcomes: Record<Outcome, number> = { sent: 0, duplicate: 0, dropped: 0, failed: 0, retry: 0 };
  const db = await getDb();
  // A banned member's actions notify nobody.
  const [actorBanned] = await db.select({ did: bannedMember.did }).from(bannedMember).where(eq(bannedMember.did, event.actorDid)).limit(1);
  if (actorBanned) return outcomes;
  const prepared = await prepare(event);
  if (!prepared) return outcomes;
  const deliveries = planDeliveries(await candidatesFor(event.type, prepared.recipients), prepared.exclude);
  const key = eventKey(event);
  for (const d of deliveries) outcomes[await deliver(key, event, d, prepared.message)]++;
  if (deliveries.length) log.info("Notifications for an event", { type: event.type, key, ...outcomes });
  if (outcomes.retry) throw new RetryableNotifyError(`${outcomes.retry} notification(s) to retry`);
  return outcomes;
}

/** Deletes notification_sent rows older than SENT_RETENTION_DAYS. Run by the index tick. */
export async function pruneSentNotifications(): Promise<number> {
  const db = await getDb();
  const deleted = await db
    .delete(notificationSent)
    .where(lt(notificationSent.sentAt, sql`now() - make_interval(days => ${SENT_RETENTION_DAYS})`))
    .returning({ key: notificationSent.eventKey });
  return deleted.length;
}
