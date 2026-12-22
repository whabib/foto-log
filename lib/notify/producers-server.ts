import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { fotologGroup, groupPost } from "@/lib/db/schema";
import { log } from "@/lib/log";
import { didOfAtUri, freshEnough } from "./events";
import { publishEvent } from "./publish-server";

/*
 * Where notifiable things happen. Each publishes an event and never throws:
 * notifications must never fail what caused them.
 */

/**
 * foto-log posted a photo at `rkey` in `repo`. A group's repo gives a
 * group_photo by `postedBy` (a member, or the group itself); anyone else's a
 * friend_photo.
 */
export async function photoPosted(opts: { repo: string; rkey: string; postedBy: string; isGroup: boolean; at: Date }): Promise<void> {
  const at = opts.at.toISOString();
  await publishEvent(
    opts.isGroup
      ? { type: "group_photo", groupDid: opts.repo, actorDid: opts.postedBy, rkey: opts.rkey, at }
      : { type: "friend_photo", actorDid: opts.repo, rkey: opts.rkey, at },
  );
}

/**
 * Jetstream brought a new photo record (a create, never an update or a
 * backfill). Photos created over a day before are skipped, so replaying a
 * long stretch after an outage doesn't send stale notifications. foto-log's
 * own posts arrive here too; the consumer sends each notification once.
 */
export async function photoCreatedOnJetstream(did: string, rkey: string, createdAt: string): Promise<void> {
  if (!freshEnough(createdAt)) return;
  try {
    const db = await getDb();
    const [group] = await db.select({ did: fotologGroup.did }).from(fotologGroup).where(eq(fotologGroup.did, did)).limit(1);
    let postedBy = did;
    if (group) {
      // Credited to a member only when foto-log recorded the post (the record's own credit isn't trusted).
      const [post] = await db
        .select({ memberDid: groupPost.memberDid })
        .from(groupPost)
        .where(and(eq(groupPost.groupDid, did), eq(groupPost.rkey, rkey)))
        .limit(1);
      postedBy = post?.memberDid ?? did;
    }
    await photoPosted({ repo: did, rkey, postedBy, isGroup: Boolean(group), at: new Date(createdAt) });
  } catch (err) {
    log.warn("Couldn't publish a photo notification from Jetstream", { did, rkey, err });
  }
}

/** Someone signed a photo's guestbook on foto-log.com: a top-level entry, not a reply. */
export async function guestbookSigned(opts: {
  actorDid: string;
  ownerDid: string;
  postRkey: string;
  commentUri: string;
  text: string;
  at: string;
}): Promise<void> {
  await publishEvent({ type: "photo_comment", ...opts });
}

/**
 * Someone replied to a guestbook entry on foto-log.com. Its author is told,
 * unless they replied to themselves.
 */
export async function guestbookReplied(opts: {
  actorDid: string;
  ownerDid: string;
  postRkey: string;
  parentUri: string;
  commentUri: string;
  text: string;
  at: string;
}): Promise<void> {
  if (didOfAtUri(opts.parentUri) === opts.actorDid) return;
  await publishEvent({ type: "comment_reply", ...opts });
}
