import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import type { CurrentUser } from "@/lib/auth";
import { getDb, getPool, withLock } from "@/lib/db";
import { friendIndex, member } from "@/lib/db/schema";
import {
  FRIEND_CARDS,
  FRIEND_COLLECTION,
  MAX_FRIENDS,
  type FriendCard,
  type FriendEntry,
  friendEntryFromRecord,
  friendFromRecord,
  type FriendRow,
  friendRecordKey,
  newestCards,
  STARTER_FRIEND,
} from "@/lib/friends";
import { type Actor, resolveActor } from "@/lib/identity";
import { agentFor, PhotoError } from "@/lib/photos/server";
import { photoKeyPath, thumbnailUrl } from "@/lib/photos/urls";
import { fetchFromRepo } from "@/lib/repo-fetch";
import { TtlCache } from "@/lib/ttl-cache";
import { log } from "@/lib/log";

/** listRecords pages (of 100) to read for one list: enough for a full one. */
const MAX_LIST_PAGES = Math.ceil(MAX_FRIENDS / 100);

// A member's own changes clear their entry.
const listCache = new TtlCache<string, string[]>(60_000, 5000);
// Whether one member is on another's list, keyed "viewer subject".
const onListCache = new TtlCache<string, boolean>(60_000, 10_000);

/**
 * The DIDs on `actor`'s Friends/Favorites list, read from their repo, in
 * record key order. Invalid records are skipped. Empty if it can't be read.
 */
export async function listFriends(actor: Actor, opts: { fresh?: boolean } = {}): Promise<string[]> {
  if (!opts.fresh) {
    const hit = listCache.get(actor.did);
    if (hit) return hit.value;
  }
  return (await readFriends(actor)).friends.map((f) => f.did);
}

/** How many are on `actor`'s Friends/Favorites list, or null if it couldn't all be read. */
export async function friendCount(actor: Actor): Promise<number | null> {
  const hit = listCache.get(actor.did);
  if (hit) return hit.value.length;
  const { friends, complete } = await readFriends(actor);
  return complete ? friends.length : null;
}

/**
 * Reads `actor`'s list, caching it once it's all read. If a page can't be
 * read, returns what was read before it, not complete and not cached.
 */
async function readFriends(owner: Actor): Promise<{ friends: FriendEntry[]; complete: boolean }> {
  let actor = owner;
  const { jsonToLex } = await import("@atproto/lexicon");
  const friends: FriendEntry[] = [];
  let cursor: string | undefined;
  // Set once the last page is read. A list longer than MAX_LIST_PAGES pages
  // (written by another app) stops short: not complete, so not cached or
  // reconciled.
  let complete = false;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const url = (pds: URL) => {
      const u = new URL("/xrpc/com.atproto.repo.listRecords", pds);
      u.searchParams.set("repo", actor.did);
      u.searchParams.set("collection", FRIEND_COLLECTION);
      u.searchParams.set("limit", "100");
      if (cursor) u.searchParams.set("cursor", cursor);
      return u;
    };
    let body: { cursor?: string; records?: { uri: string; value: unknown }[] };
    try {
      const fetched = await fetchFromRepo(actor, url);
      const res = fetched.res;
      actor = fetched.actor;
      if (!res.ok) {
        log.warn("Couldn't list friends", { did: actor.did, status: res.status });
        return { friends, complete: false };
      }
      body = await res.json();
    } catch (err) {
      log.warn("Couldn't list friends", { did: actor.did, err });
      return { friends, complete: false };
    }
    const records = body.records ?? [];
    for (const r of records) {
      const entry = friendEntryFromRecord(r.uri.split("/").pop() ?? "", jsonToLex(r.value));
      if (entry && entry.did !== actor.did) friends.push(entry);
    }
    if (records.length === 0 || !body.cursor || body.cursor === cursor) {
      complete = true;
      break;
    }
    cursor = body.cursor;
  }
  if (!complete) {
    log.warn("Friends/Favorites list is longer than foto-log reads", { did: actor.did, pages: MAX_LIST_PAGES });
    return { friends, complete: false };
  }
  listCache.set(
    actor.did,
    friends.map((f) => f.did),
  );
  return { friends, complete: true };
}

/**
 * Whether `did` is on `viewerDid`'s list. Reads that one record, so it's
 * right however long the list is. False if it can't be read.
 */
export async function isOnList(viewerDid: string, did: string): Promise<boolean> {
  const key = `${viewerDid} ${did}`;
  const hit = onListCache.get(key);
  if (hit) return hit.value;
  const rkey = friendRecordKey(did);
  const viewer = rkey ? await resolveActor(viewerDid) : null;
  if (!rkey || !viewer) return false;
  const url = (pds: URL) => {
    const u = new URL("/xrpc/com.atproto.repo.getRecord", pds);
    u.searchParams.set("repo", viewer.did);
    u.searchParams.set("collection", FRIEND_COLLECTION);
    u.searchParams.set("rkey", rkey);
    return u;
  };
  let onList: boolean;
  try {
    const { res } = await fetchFromRepo(viewer, url);
    if (res.ok) {
      const body = (await res.json()) as { value: unknown };
      const { jsonToLex } = await import("@atproto/lexicon");
      onList = friendFromRecord(rkey, jsonToLex(body.value)) === did;
    } else if (res.status === 400) {
      onList = false; // RecordNotFound
    } else {
      log.warn("Couldn't read friend record", { viewer: viewerDid, did, status: res.status });
      return false;
    }
  } catch (err) {
    log.warn("Couldn't read friend record", { viewer: viewerDid, did, err });
    return false;
  }
  onListCache.set(key, onList);
  return onList;
}

/**
 * The members among `dids`, each with their handle and newest photo, from
 * the member table and the photo index. DIDs that aren't foto-log members,
 * or are banned, are left out: they stay on the list and show up once they
 * sign in, or the ban is lifted.
 */
export async function memberRows(dids: string[]): Promise<FriendRow[]> {
  if (dids.length === 0) return [];
  const pool = await getPool();
  const { rows } = await pool.query<{
    did: string;
    handle: string | null;
    fotolog_name: string | null;
    show_fotolog_name: boolean;
    rkey: string | null;
    image_cid: string | null;
    alt: string | null;
    created_at: Date | null;
  }>(
    `SELECT m.did, m.handle, m.fotolog_name, m.show_fotolog_name, p.rkey, p.image_cid, p.alt, p.created_at
     FROM member m
     LEFT JOIN LATERAL (
       SELECT rkey, image_cid, alt, created_at FROM photo_index
       WHERE did = m.did AND created_at <= now() + interval '5 minutes'
         AND NOT EXISTS (SELECT 1 FROM flagged_photo f WHERE f.did = photo_index.did AND f.rkey = photo_index.rkey)
       ORDER BY created_at DESC LIMIT 1
     ) p ON true
     WHERE m.did = ANY($1::text[])
       AND NOT EXISTS (SELECT 1 FROM unlisted_member b WHERE b.did = m.did)`,
    [dids],
  );
  return rows.map((r) => {
    const name = r.show_fotolog_name ? r.fotolog_name : null;
    const owner = { did: r.did, handle: r.handle, name };
    const latest: FriendCard | null =
      r.image_cid && r.rkey && r.created_at
        ? {
            did: r.did,
            handle: r.handle,
            name,
            path: photoKeyPath(owner, r.rkey),
            thumbnail: thumbnailUrl(r.did, r.image_cid),
            alt: r.alt ?? "",
            createdAt: r.created_at.toISOString(),
          }
        : null;
    return { did: r.did, handle: r.handle, name, latest };
  });
}

/**
 * The right column of `owner`'s page: the friends on their list with the
 * newest photos, one card each, newest first.
 */
export async function friendCards(owner: Actor, count = FRIEND_CARDS): Promise<FriendCard[]> {
  const rows = await memberRows(await listFriends(owner));
  return newestCards(
    rows.map((r) => r.latest),
    count,
  );
}

/** Everyone on `owner`'s list who is a foto-log member, with their newest photos, for the full page. */
export async function allFriends(owner: Actor): Promise<FriendRow[]> {
  return memberRows(await listFriends(owner));
}

/** Whether `did` has signed in to foto-log, so can be added to a Friends/Favorites list. */
export async function isMember(did: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select({ did: member.did }).from(member).where(eq(member.did, did)).limit(1);
  return row !== undefined;
}

function errorName(err: unknown): string | undefined {
  const e = err as { error?: unknown } | null;
  return typeof e?.error === "string" ? e.error : undefined;
}

function isScopeError(err: unknown): boolean {
  const e = err as { status?: unknown; error?: unknown; message?: unknown } | null;
  return e?.status === 403 || /scope/i.test(String(e?.error ?? "") + String(e?.message ?? ""));
}

function checkFriend(user: CurrentUser, did: string): string {
  const rkey = friendRecordKey(did);
  if (!rkey) throw new PhotoError("invalid", "That member can't be added to Friends/Favorites.");
  if (did === user.did) throw new PhotoError("invalid", "You can't add yourself to your Friends/Favorites.");
  return rkey;
}

async function writeList(user: CurrentUser, did: string, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (err) {
    if (isScopeError(err)) {
      // Sessions from before this feature didn't ask to write the list.
      throw new PhotoError(
        "session_expired",
        "foto-log needs your permission to save your Friends/Favorites. Please sign in again.",
      );
    }
    throw err;
  } finally {
    listCache.delete(user.did);
    onListCache.delete(`${user.did} ${did}`);
  }
}

/**
 * Adds `did` to `user`'s Friends/Favorites. Adding someone already on the
 * list does nothing. Only foto-log members can be added, except the starter
 * friend for new members.
 */
export async function addFriend(user: CurrentUser, did: string, opts: { starter?: boolean } = {}): Promise<void> {
  const rkey = checkFriend(user, did);
  if (!opts.starter && !(await isMember(did))) {
    throw new PhotoError("invalid", "Only foto-log members can be added. Invite them to start a fotolog!");
  }
  const self = await resolveActor(user.did);
  const list = self ? await listFriends(self, { fresh: true }) : [];
  if (list.length >= MAX_FRIENDS && !list.includes(did)) {
    throw new PhotoError(
      "invalid",
      `Your Friends/Favorites is full. It can hold ${MAX_FRIENDS.toLocaleString("en-US")} members; remove someone to add another.`,
    );
  }
  const agent = await agentFor(user.did);
  // When the record was written now; null if it was already there, with its own date.
  let addedAt: Date | null = null;
  await writeList(user, did, async () => {
    try {
      // swapRecord: null only writes if the record doesn't exist yet.
      await agent.com.atproto.repo.putRecord({
        repo: user.did,
        collection: FRIEND_COLLECTION,
        rkey,
        swapRecord: null,
        record: { $type: FRIEND_COLLECTION, subject: did, createdAt: new Date().toISOString() },
      });
      addedAt = new Date();
    } catch (err) {
      if (errorName(err) !== "InvalidSwap") throw err; // already on the list
    }
  });
  await keepIndexed(() => indexFriend(user.did, did, addedAt), { owner: user.did, subject: did });
}

/** Removes `did` from `user`'s Friends/Favorites. */
export async function removeFriend(user: CurrentUser, did: string): Promise<void> {
  const rkey = checkFriend(user, did);
  const agent = await agentFor(user.did);
  await writeList(user, did, async () => {
    await agent.com.atproto.repo.deleteRecord({ repo: user.did, collection: FRIEND_COLLECTION, rkey });
  });
  await keepIndexed(() => unindexFriend(user.did, did), { owner: user.did, subject: did });
}

/**
 * On a member's first sign-in, starts their Friends/Favorites with
 * @foto-log.com. Runs once per member: later sign-ins, or removing it,
 * don't add it again. If the add fails, it's tried again next sign-in.
 * Returns whether this sign-in made them a member.
 */
export async function welcomeNewMember(user: CurrentUser): Promise<boolean> {
  try {
    // One sign-in at a time per member, across servers, so an overlapping
    // first sign-in can't add @foto-log.com again after it's been removed.
    return await withLock(`welcome:${user.did}`, async () => {
      const db = await getDb();
      const [known] = await db.select({ did: member.did }).from(member).where(eq(member.did, user.did)).limit(1);
      if (known) return false;
      const starter = await resolveActor(STARTER_FRIEND);
      if (!starter) {
        log.warn("Couldn't resolve the starter friend", { handle: STARTER_FRIEND });
        return false; // tried again next sign-in
      }
      // The starter account shows up on lists once it has signed in itself.
      if (starter.did !== user.did) await addFriend(user, starter.did, { starter: true });
      const added = await db
        .insert(member)
        .values({ did: user.did, handle: user.handle })
        .onConflictDoNothing()
        .returning({ did: member.did });
      return added.length > 0;
    });
  } catch (err) {
    log.error("Couldn't welcome new member", { did: user.did, err });
    return false;
  }
}

/**
 * Updates friend_index after foto-log's own write to a list. The write to
 * the repo already worked, so a failure here is only logged: Jetstream
 * brings the same change within a few minutes.
 */
async function keepIndexed(update: () => Promise<void>, ctx: { owner: string; subject: string }): Promise<void> {
  try {
    await update();
  } catch (err) {
    log.warn("Couldn't update the friend index; Jetstream will", { ...ctx, err });
  }
}

/**
 * Runs `fn` while no other change to `ownerDid`'s rows in friend_index
 * runs, on any instance. A backfill holds it from reading the list to
 * writing it, so a remove that lands meanwhile waits and is applied after
 * it, rather than being undone by the backfill's older read.
 */
function withFriendLock<T>(ownerDid: string, fn: () => Promise<T>): Promise<T> {
  return withLock(`friend-index:${ownerDid}`, fn);
}

/**
 * Records that `subjectDid` is on `ownerDid`'s list, if `ownerDid` is a
 * member. A member who deleted their foto-log isn't one, so a late
 * Jetstream event or backfill can't index their list again. `createdAt` is
 * the record's; null when it isn't known, which keeps an indexed row's date
 * (or uses now for a new row).
 */
export async function indexFriend(ownerDid: string, subjectDid: string, createdAt: Date | null): Promise<void> {
  await withFriendLock(ownerDid, () => writeFriendRow(ownerDid, subjectDid, createdAt));
}

async function writeFriendRow(ownerDid: string, subjectDid: string, createdAt: Date | null): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    INSERT INTO ${friendIndex} (owner_did, subject_did, created_at, indexed_at)
    SELECT ${ownerDid}, ${subjectDid}, COALESCE(${createdAt}::timestamptz, now()), now()
    WHERE EXISTS (SELECT 1 FROM ${member} WHERE ${member.did} = ${ownerDid} FOR SHARE)
    ON CONFLICT (owner_did, subject_did) DO UPDATE SET
      indexed_at = excluded.indexed_at,
      created_at = COALESCE(${createdAt}::timestamptz, ${friendIndex.createdAt})`);
}

/** Records that `subjectDid` is no longer on `ownerDid`'s list. */
export async function unindexFriend(ownerDid: string, subjectDid: string): Promise<void> {
  await withFriendLock(ownerDid, async () => {
    const db = await getDb();
    await db
      .delete(friendIndex)
      .where(and(eq(friendIndex.ownerDid, ownerDid), eq(friendIndex.subjectDid, subjectDid)));
  });
}

/**
 * Copies a member's Friends/Favorites list from their repo into
 * friend_index, and drops rows for friends no longer on it. Returns false
 * if the list couldn't all be read; then nothing is dropped, and the member
 * is tried again later.
 */
export async function backfillFriends(did: string): Promise<boolean> {
  const actor = await resolveActor(did);
  if (!actor) return false;
  const db = await getDb();
  // Adds and removes (foto-log's and Jetstream's) wait until this is done,
  // so none lands between reading the list and writing what was read.
  return withFriendLock(did, async () => {
    const [{ readStart }] = (await db.execute<{ readStart: string | Date }>(sql`SELECT now() AS "readStart"`)).rows;
    const { friends, complete } = await readFriends(actor);
    if (!complete) return false;
    for (const f of friends) await writeFriendRow(did, f.did, f.createdAt);
    await db
      .delete(friendIndex)
      .where(and(eq(friendIndex.ownerDid, did), lt(friendIndex.indexedAt, new Date(readStart))));
    await db.update(member).set({ friendsIndexedAt: new Date() }).where(eq(member.did, did));
    return true;
  });
}

/** The most members the reverse list shows, newest additions first. */
export const MAX_FRIEND_OF = 5_000;

/**
 * Who has `subject` on their Friends/Favorites: the members (not banned)
 * whose lists hold them, from friend_index, with their newest photos.
 */
export async function friendOf(subject: Actor): Promise<FriendRow[]> {
  const db = await getDb();
  const owners = await db
    .select({ did: friendIndex.ownerDid })
    .from(friendIndex)
    .innerJoin(member, eq(member.did, friendIndex.ownerDid))
    .where(
      and(
        eq(friendIndex.subjectDid, subject.did),
        sql`NOT EXISTS (SELECT 1 FROM unlisted_member b WHERE b.did = ${friendIndex.ownerDid})`,
      ),
    )
    .orderBy(sql`${friendIndex.createdAt} DESC`)
    .limit(MAX_FRIEND_OF);
  return memberRows(owners.map((o) => o.did).filter((d) => d !== subject.did));
}
