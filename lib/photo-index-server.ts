import "server-only";
import { isValidRecordKey } from "@atproto/syntax";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { invalidateImage } from "@/lib/cdn-cache-server";
import { getDb, withTryLock } from "@/lib/db";
import { appState, deletedPost, member, photoIndex } from "@/lib/db/schema";
import { friendEntryFromRecord } from "@/lib/friends";
import { backfillFriends, indexFriend, unindexFriend } from "@/lib/friends-server";
import { resolveActor } from "@/lib/identity";
import {
  eventTimeUs,
  friendChange,
  identityChange,
  instanceTimeLimit,
  jetstreamBases,
  readFirstWorking,
  jetstreamUrl,
  photoChange,
  postDelete,
} from "@/lib/jetstream";
import { assertValidPhotoRecord, type PhotoRecord } from "@/lib/photo-record";
import { deletePhotoAfterPost, scanPhotos } from "@/lib/photos/server";
import { pruneViewTokens } from "@/lib/views-server";
import { catchUpLabels, checkNewMemberLabels, type LabelCatchUp, MAX_LABEL_LAG_MS, recordRemovedImages } from "@/lib/moderation-server";
import { photoCreatedOnJetstream } from "@/lib/notify/producers-server";
import { log } from "@/lib/log";

const CURSOR_KEY = "jetstream_cursor";

/**
 * Adds or replaces one photo in the index, if `did` is a member. A member
 * who deleted their foto-log isn't one, so a late Jetstream event or
 * backfill can't index their photos again. The member row is locked while
 * writing, so this can't interleave with deleting the account.
 */
export async function indexPhoto(did: string, rkey: string, cid: string, record: PhotoRecord): Promise<void> {
  const db = await getDb();
  const imageCid = record.image.ref.toString();
  const alt = record.alt ?? null;
  const caption = record.caption ?? null;
  const createdAt = new Date(record.createdAt);
  const postRkey = postRkeyIn(did, record);
  const postCid = postRkey ? record.post.cid : null;
  // indexed_at is the database's clock, which backfill reconciliation compares against.
  const { rows } = await db.execute<{ known: boolean }>(sql`
    WITH old AS (SELECT post_rkey FROM ${photoIndex} WHERE did = ${did} AND rkey = ${rkey})
    INSERT INTO ${photoIndex} (did, rkey, cid, image_cid, alt, caption, upload_date, created_at, indexed_at, post_rkey, post_cid)
    SELECT ${did}, ${rkey}, ${cid}, ${imageCid}, ${alt}, ${caption}, ${record.uploadDate}, ${createdAt}, now(), ${postRkey}, ${postCid}
    WHERE EXISTS (SELECT 1 FROM ${member} WHERE ${member.did} = ${did} FOR SHARE)
      AND NOT EXISTS (SELECT 1 FROM ${deletedPost} WHERE ${deletedPost.did} = ${did} AND ${deletedPost.rkey} = ${postRkey})
    ON CONFLICT (did, rkey) DO UPDATE SET
      cid = excluded.cid, image_cid = excluded.image_cid, alt = excluded.alt, caption = excluded.caption,
      upload_date = excluded.upload_date, created_at = excluded.created_at, indexed_at = excluded.indexed_at,
      post_rkey = excluded.post_rkey, post_cid = excluded.post_cid
    RETURNING EXISTS (SELECT 1 FROM old WHERE old.post_rkey IS NOT DISTINCT FROM ${postRkey}) AS known`);
  if (rows.length === 0) return;
  // A new subject: labels it got before the member's lookup weren't saved.
  if (!rows[0].known) await recheckLabelsIfOlder(did, (postRkey && tidTime(postRkey)) || createdAt);
  // Removed before it was indexed, so its image couldn't be invalidated then.
  for (const image of await recordRemovedImages(did, rkey)) await invalidateImage(did, image);
}

/**
 * Has the next index run look up a member's labels again if a photo indexed
 * now was posted (`at`) before their last lookup, or before one that's
 * under way: that lookup didn't ask about it, and the stream may have sent
 * its labels before they were a member. Photos posted since are covered by
 * the stream. Until then their photos stay out of lists.
 */
async function recheckLabelsIfOlder(did: string, at: Date): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE ${member} SET labels_checked_at = NULL, labels_lookup_after = NULL, labels_looked_up = false
    WHERE did = ${did} AND (labels_checked_at IS NOT NULL OR labels_lookup_after IS NOT NULL)
      AND ${at} < COALESCE(labels_checked_at, now() - interval '1 hour')`);
}

/** When a post was made, from its record key (a TID: microseconds in sortable base 32), or null if it isn't one. */
export function tidTime(rkey: string): Date | null {
  if (!/^[2-7a-j][2-7a-z]{12}$/.test(rkey)) return null;
  // The last two characters are a clock ID; the rest is the time.
  let us = 0;
  for (const c of rkey.slice(0, 11)) us = us * 32 + "234567abcdefghijklmnopqrstuvwxyz".indexOf(c);
  return new Date(us / 1000);
}

/** The rkey of the photo's Bluesky post, when it's in the photo's own repo. */
export function postRkeyIn(did: string, record: PhotoRecord): string | null {
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(record.post.uri);
  return match && match[1] === did && isValidRecordKey(match[2]) ? match[2] : null;
}

/** Removes one photo from the index. */
export async function unindexPhoto(did: string, rkey: string): Promise<void> {
  const db = await getDb();
  await db.delete(photoIndex).where(and(eq(photoIndex.did, did), eq(photoIndex.rkey, rkey)));
}

/**
 * Indexes a record seen on Jetstream if it's a valid photo, or removes it if
 * it isn't anymore. Returns the record if it was valid.
 */
async function applyPut(did: string, rkey: string, cid: string, json: unknown): Promise<PhotoRecord | null> {
  const { jsonToLex } = await import("@atproto/lexicon");
  let record: unknown;
  try {
    record = jsonToLex(json);
    assertValidPhotoRecord(rkey, record);
  } catch {
    await unindexPhoto(did, rkey);
    return null;
  }
  await indexPhoto(did, rkey, cid, record);
  return record;
}

/** Indexes a Friends/Favorites record seen on Jetstream if it's valid, or removes it if it isn't anymore. */
async function applyFriendPut(did: string, rkey: string, json: unknown): Promise<void> {
  const { jsonToLex } = await import("@atproto/lexicon");
  let entry = null;
  try {
    entry = friendEntryFromRecord(rkey, jsonToLex(json));
  } catch {
    // Not valid lexicon JSON: treated like an invalid record.
  }
  if (entry && entry.did !== did) await indexFriend(did, entry.did, entry.createdAt);
  else await unindexFriend(did, rkey);
}

/** Most listRecords pages (of 100) to read in one backfill: decades of daily photos. */
const MAX_BACKFILL_PAGES = 200;

/**
 * Copies a member's photos from their repo into the index, and drops index
 * rows for photos that are gone from it. Returns false if the repo couldn't
 * be read; the member stays pending and is tried again later.
 */
export async function backfillMember(did: string): Promise<boolean> {
  const actor = await resolveActor(did);
  if (!actor) return false;
  const db = await getDb();
  // Rows written after this (by a post, a delete or Jetstream while the scan
  // runs) are newer than the scan, so reconciling leaves them alone.
  const [{ scanStart }] = (
    await db.execute<{ scanStart: string | Date }>(sql`SELECT now() AS "scanStart"`)
  ).rows;
  const seen = new Set<string>();
  let complete: boolean;
  try {
    complete = await scanPhotos(actor, MAX_BACKFILL_PAGES, async (photos) => {
      for (const p of photos) {
        seen.add(p.rkey);
        await indexPhoto(did, p.rkey, p.cid, p.record);
      }
    });
  } catch (err) {
    log.warn("Backfill couldn't read the repo", { did, err });
    return false;
  }
  if (complete) {
    const indexed = await db
      .select({ rkey: photoIndex.rkey })
      .from(photoIndex)
      .where(and(eq(photoIndex.did, did), lt(photoIndex.indexedAt, new Date(scanStart))));
    for (const { rkey } of indexed) {
      if (!seen.has(rkey)) {
        await db
          .delete(photoIndex)
          .where(and(eq(photoIndex.did, did), eq(photoIndex.rkey, rkey), lt(photoIndex.indexedAt, new Date(scanStart))));
      }
    }
  } else {
    // Only a repo far past one photo a day gets here: keep what was read, delete nothing.
    log.warn("Backfill stopped at its page limit", { did, pages: MAX_BACKFILL_PAGES });
  }
  await db.update(member).set({ backfilledAt: new Date(), handle: actor.handle }).where(eq(member.did, did));
  // The list too, so the weekly refresh catches missed list changes. Its own
  // failure leaves friends_indexed_at alone, and a later tick retries it.
  await backfillFriends(did).catch((err) => log.warn("Couldn't backfill a member's Friends/Favorites", { did, err }));
  return true;
}

/** Records a member's current handle, as seen at sign-in or after a handle change. */
export async function rememberHandle(did: string, handle: string | null): Promise<void> {
  const db = await getDb();
  await db.update(member).set({ handle }).where(eq(member.did, did));
}

/** Re-resolves a member's handle after Jetstream reports an identity change. */
async function refreshHandle(did: string): Promise<void> {
  // Skip the cache: it may still hold the DID document from before the change.
  const actor = await resolveActor(did, { fresh: true });
  if (actor) {
    await rememberHandle(did, actor.handle);
    // A member who changes to name.foto-log.com, where `name` is someone
    // else's Fotolog name, is signed out; the sign-in check keeps them out.
    const [{ pdsHandleClash }, { endAllSessions }] = await Promise.all([
      import("@/lib/pds-handles-server"),
      import("@/lib/auth"),
    ]);
    const clash = await pdsHandleClash(did, actor.handle);
    if (clash) {
      log.warn("Signed out a member whose new handle clashes with a Fotolog name", { did, name: clash });
      await endAllSessions(did);
    }
  } else {
    // Keep the old handle, and queue a backfill, which resolves it again.
    const db = await getDb();
    await db.update(member).set({ backfilledAt: null }).where(eq(member.did, did));
  }
}

/** How long sign-in waits for a new member's backfill; the indexer finishes it otherwise. */
const SIGN_IN_BACKFILL_MS = 3000;

/**
 * Copies a member's photos into the index on their first sign-in, so they
 * show up on the home page straight away. Gives up waiting after a few
 * seconds; the next indexer run picks it up.
 */
export async function backfillOnSignIn(did: string): Promise<void> {
  try {
    const db = await getDb();
    const [row] = await db.select({ at: member.backfilledAt }).from(member).where(eq(member.did, did)).limit(1);
    if (!row || row.at) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      backfillMember(did)
        .then(() => checkNewMemberLabels(did))
        .catch((err) => log.warn("Sign-in backfill failed; the indexer will retry", { did, err })),
      new Promise((resolve) => {
        timer = setTimeout(resolve, SIGN_IN_BACKFILL_MS);
      }),
    ]);
    clearTimeout(timer);
  } catch (err) {
    log.warn("Sign-in backfill failed; the indexer will retry", { did, err });
  }
}

export type IndexedPhoto = {
  did: string;
  rkey: string;
  imageCid: string;
  alt: string | null;
  caption: string | null;
  uploadDate: string;
  createdAt: Date;
};

/**
 * The newest photo of each of the `limit` members who posted most recently,
 * newest first. Only members who have signed in to foto-log, and aren't
 * banned, are listed.
 */
export async function recentPhotos(limit: number): Promise<(IndexedPhoto & { name: string | null })[]> {
  const db = await getDb();
  const { rows } = await db.execute<{
    did: string;
    rkey: string;
    image_cid: string;
    alt: string | null;
    caption: string | null;
    upload_date: string;
    created_at: string | Date;
    name: string | null;
  }>(sql`
    SELECT * FROM (
      SELECT DISTINCT ON (p.did) p.did, p.rkey,
        CASE WHEN m.show_fotolog_name THEN m.fotolog_name END AS name, p.image_cid, p.alt, p.caption, p.upload_date, p.created_at
      FROM ${photoIndex} p
      JOIN ${member} m ON m.did = p.did
      WHERE p.created_at <= now() + interval '5 minutes'
        AND NOT EXISTS (SELECT 1 FROM hidden_member h WHERE h.did = p.did)
        AND NOT EXISTS (SELECT 1 FROM flagged_photo f WHERE f.did = p.did AND f.rkey = p.rkey)
      ORDER BY p.did, p.created_at DESC
    ) latest
    ORDER BY created_at DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({
    did: r.did,
    rkey: r.rkey,
    imageCid: r.image_cid,
    alt: r.alt,
    caption: r.caption,
    uploadDate: r.upload_date,
    createdAt: new Date(r.created_at),
    name: r.name,
  }));
}

/** How long one catch-up may keep reading Jetstream. */
const CATCH_UP_MS = 45_000;
/**
 * Stop when Jetstream has been quiet this long. Account and identity events
 * come through the photo filter too, so a healthy replay is never quiet for
 * long; quiet means something stalled, and the next run retries from the cursor.
 */
const IDLE_MS = 10_000;
/** How far back the first catch-up starts; older photos come from backfills. */
const FIRST_CURSOR_LOOKBACK_US = 60 * 60 * 1_000_000;

async function readCursor(): Promise<number | null> {
  const db = await getDb();
  const [row] = await db.select().from(appState).where(eq(appState.key, CURSOR_KEY)).limit(1);
  const n = row ? Number(row.value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function writeCursor(us: number): Promise<void> {
  const db = await getDb();
  const value = String(us);
  await db
    .insert(appState)
    .values({ key: CURSOR_KEY, value })
    .onConflictDoUpdate({ target: appState.key, set: { value, updatedAt: new Date() } });
}

export type CatchUpResult = {
  events: number;
  changes: number;
  cursor: number;
  /** How far the saved cursor is behind real time when the catch-up ends. */
  lagSeconds: number;
  /** The Jetstream instance read from (the last one tried, if none worked). */
  host: string;
  stoppedBy: "caught-up" | "quiet" | "time" | "error";
};

/**
 * How far before the saved cursor each read starts. Each Jetstream instance
 * stamps events with its own clock, and the saved cursor may come from a
 * different instance than the one read now (a fallback last run, the
 * primary this run), so the same moment can land a little apart on two of
 * them. Replaying a few seconds twice is harmless: every change is
 * idempotent and applied in order.
 */
const CURSOR_REWIND_US = 10 * 1_000_000;

/**
 * Reads foto-log photo changes from Jetstream since the saved cursor and
 * applies them to the index, then saves the new cursor. Stops once it
 * reaches the present, goes quiet, or runs out of time. If an instance
 * can't be reached, or stops before getting past the saved cursor, tries
 * the next one.
 */
async function catchUp(): Promise<CatchUpResult> {
  const startUs = Date.now() * 1000;
  const deadlineAt = Date.now() + CATCH_UP_MS;
  const saved = await readCursor();
  let cursor = saved ?? startUs - FIRST_CURSOR_LOOKBACK_US;
  const db = await getDb();
  // Identity events and posts cover the whole network; only members' handle changes and post deletes matter.
  const members = new Set((await db.select({ did: member.did }).from(member)).map((m) => m.did));
  let events = 0;
  let changes = 0;
  // Apply events one at a time, in order.
  let queue = Promise.resolve();
  // The first failed write. Later events are skipped so the cursor stops before it.
  let failed: { err: unknown } | undefined;

  /** Reads one Jetstream instance until it stops; returns why, and how many messages it sent. */
  const readFrom = (base: string, fromUs: number, timeLimitMs: number) =>
    new Promise<{ stoppedBy: CatchUpResult["stoppedBy"]; received: number }>((resolve) => {
      const ws = new WebSocket(jetstreamUrl(base, fromUs));
      let received = 0;
      let idle: ReturnType<typeof setTimeout> | undefined;
      const finish = (why: CatchUpResult["stoppedBy"]) => {
        clearTimeout(idle);
        clearTimeout(deadline);
        ws.close();
        resolve({ stoppedBy: why, received });
      };
      const deadline = setTimeout(() => finish("time"), timeLimitMs);
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => finish("quiet"), IDLE_MS);
      };
      // Armed before the handshake too, so an instance that never answers leaves time for the next.
      touch();
      ws.addEventListener("open", touch);
      ws.addEventListener("error", () => finish("error"));
      ws.addEventListener("close", () => finish("error"));
      ws.addEventListener("message", (msg) => {
        touch();
        received++;
        let event: unknown;
        try {
          event = JSON.parse(String(msg.data));
        } catch {
          return;
        }
        events++;
        const t = eventTimeUs(event);
        const change = photoChange(event);
        // Only members' lists: anyone else's would be dropped by indexFriend anyway.
        const listChange = friendChange(event);
        const memberListChange = listChange && members.has(listChange.did) ? listChange : null;
        const deleted = postDelete(event);
        const deletedByMember = deleted && members.has(deleted.did) ? deleted : null;
        const handleChange = identityChange(event);
        const handleDid = handleChange && members.has(handleChange) ? handleChange : null;
        queue = queue
          .then(async () => {
            if (failed) return;
            if (change) {
              changes++;
              if (change.kind === "delete") await unindexPhoto(change.did, change.rkey);
              else {
                const record = await applyPut(change.did, change.rkey, change.cid, change.record);
                // New photos only (not edits); members only, since indexPhoto skipped anyone else.
                if (record && change.created && members.has(change.did)) {
                  await photoCreatedOnJetstream(change.did, change.rkey, record.createdAt);
                }
              }
            }
            if (memberListChange) {
              changes++;
              if (memberListChange.kind === "delete") await unindexFriend(memberListChange.did, memberListChange.rkey);
              else await applyFriendPut(memberListChange.did, memberListChange.rkey, memberListChange.record);
            }
            if (deletedByMember) {
              changes++;
              await db.insert(deletedPost).values(deletedByMember).onConflictDoNothing();
            }
            if (handleDid) await refreshHandle(handleDid);
            if (t !== null && t > cursor) cursor = t;
          })
          .catch((err: unknown) => {
            failed ??= { err };
            finish("error");
          });
        if (t !== null && t >= startUs) finish("caught-up");
      });
    });

  const bases = jetstreamBases(process.env.JETSTREAM_URL);
  let stoppedBy: CatchUpResult["stoppedBy"] = "time";
  let host = "";
  await readFirstWorking(bases, async (base, instancesAfter) => {
    const timeLeft = deadlineAt - Date.now();
    if (timeLeft <= 0) return null;
    host = new URL(base).host;
    const before = cursor;
    const from = Math.max(1, before - CURSOR_REWIND_US);
    // Leaves the instances after this one time to be tried.
    const limit = instanceTimeLimit(timeLeft, instancesAfter);
    const outcome = await readFrom(base, from, limit);
    await queue;
    stoppedBy = outcome.stoppedBy;
    if (failed) return false;
    // The stream always carries posts, so an instance that stops without
    // getting past the saved cursor is down or stalled. Replaying the rewind
    // window and then going silent counts: on 2026-12-07 jetstream2.us-east
    // did that for hours, and every run stopped there. Running out of this
    // instance's share of the time, short of the run's own deadline, counts too.
    const cutShort = stoppedBy === "time" && limit < timeLeft;
    const stalled = cursor <= before && (stoppedBy === "error" || stoppedBy === "quiet" || cutShort);
    if (stalled) {
      log.warn("Jetstream instance stalled before the saved cursor; trying the next one", {
        host,
        stoppedBy,
        received: outcome.received,
      });
    }
    return stalled;
  });

  // Saved only up to the last event applied, so the next run picks up from there.
  await writeCursor(cursor);
  if (failed) throw failed.err;
  const lagSeconds = Math.max(0, Math.round((Date.now() * 1000 - cursor) / 1_000_000));
  return { events, changes, cursor, lagSeconds, host, stoppedBy };
}

/**
 * Deletes the photos that shared a Bluesky post their member deleted, or
 * drops them from the index when the member's sign-in is gone. A failure
 * leaves the photo matched, so the next run tries again.
 */
async function deletePhotosOfDeletedPosts(): Promise<number> {
  const db = await getDb();
  const matched = await db
    .select({ did: photoIndex.did, rkey: photoIndex.rkey, postRkey: deletedPost.rkey })
    .from(photoIndex)
    .innerJoin(deletedPost, and(eq(deletedPost.did, photoIndex.did), eq(deletedPost.rkey, photoIndex.postRkey)));
  let done = 0;
  for (const { did, rkey, postRkey } of matched) {
    try {
      const outcome = await deletePhotoAfterPost(did, rkey, postRkey);
      if (outcome === "no_sign_in") log.warn("Hiding a photo whose Bluesky post was deleted", { did, rkey });
      // Only the row for that post: a photo posted again at the key stays.
      await db
        .delete(photoIndex)
        .where(and(eq(photoIndex.did, did), eq(photoIndex.rkey, rkey), eq(photoIndex.postRkey, postRkey)));
      done++;
    } catch (err) {
      log.warn("Couldn't delete a photo whose Bluesky post was deleted; trying again next run", { did, rkey, err });
    }
  }
  return done;
}

/** Members whose photos haven't been copied into the index yet, a few per tick. */
const BACKFILLS_PER_TICK = 5;
/**
 * Members whose Friends/Favorites lists haven't been copied into
 * friend_index yet, a few per tick. A list is at most 25 listRecords pages,
 * and most are one.
 */
const FRIEND_BACKFILLS_PER_TICK = 10;
/**
 * Members whose last backfill is older than this get one again, one per
 * tick when no new members are waiting. A safety net for changes Jetstream
 * missed, such as while the indexer was down longer than Jetstream keeps
 * events.
 */
const REFRESH_AFTER_DAYS = 7;

async function backfillPending(): Promise<{ backfilled: number; refreshed: number; friendLists: number }> {
  const db = await getDb();
  // In random order, so members whose repos can't be read don't hold up the rest.
  const pending = await db
    .select({ did: member.did })
    .from(member)
    .where(isNull(member.backfilledAt))
    .orderBy(sql`random()`)
    .limit(BACKFILLS_PER_TICK);
  let backfilled = 0;
  for (const { did } of pending) {
    if (await backfillMember(did).catch(() => false)) backfilled++;
  }
  let refreshed = 0;
  if (pending.length < BACKFILLS_PER_TICK) {
    const stale = await db
      .select({ did: member.did })
      .from(member)
      .where(lt(member.backfilledAt, sql`now() - make_interval(days => ${REFRESH_AFTER_DAYS})`))
      .orderBy(sql`random()`)
      .limit(1);
    for (const { did } of stale) {
      if (await backfillMember(did).catch(() => false)) refreshed++;
    }
  }
  // Lists not indexed yet: members from before friend_index, and any whose
  // backfill couldn't read their list.
  const lists = await db
    .select({ did: member.did })
    .from(member)
    .where(isNull(member.friendsIndexedAt))
    .orderBy(sql`random()`)
    .limit(FRIEND_BACKFILLS_PER_TICK);
  let friendLists = 0;
  for (const { did } of lists) {
    const done = await backfillFriends(did).catch((err) => {
      log.warn("Couldn't backfill a member's Friends/Favorites", { did, err });
      return false;
    });
    if (done) friendLists++;
  }
  return { backfilled, refreshed, friendLists };
}

/**
 * One run of the indexer: Jetstream catch-up, then deleting photos whose
 * Bluesky posts were deleted, then a few pending member backfills (or one
 * refresh of a member backfilled long ago) and Friends/Favorites list backfills, then moderation labels
 * from Bluesky's label stream. Returns null if another instance is already running it.
 */
export async function indexTick(): Promise<{
  catchUp: CatchUpResult;
  postDeletes: number;
  backfilled: number;
  refreshed: number;
  friendLists: number;
  labels: LabelCatchUp | null;
} | null> {
  return withTryLock("photo-index-tick", async () => {
    const result = await catchUp();
    const postDeletes = await deletePhotosOfDeletedPosts();
    const { backfilled, refreshed, friendLists } = await backfillPending();
    await pruneViewTokens();
    // Labels are on their own stream; a failure there mustn't fail the photo index.
    // Both failures below are ERRORs that the "moderation labels" alert policy matches (infra/monitoring).
    let labels: LabelCatchUp | null = null;
    try {
      labels = await catchUpLabels();
      const lagMs = labels.newest ? Date.now() - labels.newest.getTime() : null;
      if (labels.stoppedBy === "error") {
        log.error("Moderation labels: catch-up failed", { labels });
      } else if (lagMs !== null && lagMs > MAX_LABEL_LAG_MS) {
        log.error("Moderation labels: the stream is behind", { labels, lagSeconds: Math.round(lagMs / 1000) });
      }
    } catch (err) {
      log.error("Moderation labels: catch-up failed", { err });
    }
    return { catchUp: result, postDeletes, backfilled, refreshed, friendLists, labels };
  });
}
