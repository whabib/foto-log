import "server-only";
import { Agent } from "@atproto/api";
import type { OAuthSession } from "@atproto/oauth-client-node";
import { isValidRecordKey } from "@atproto/syntax";
import type { CurrentUser } from "@/lib/auth";
import { baseUrl } from "@/lib/config";
import { resolveActor, type Actor } from "@/lib/identity";
import { primaryName } from "@/lib/fotolog-name-server";
import { isBanned } from "@/lib/bans-server";
import { claimGroupPost, forgetGroupPost, getGroup, membership, recordGroupPost, releaseGroupPost } from "@/lib/groups-server";
import { getOAuthClient } from "@/lib/oauth/client";
import { fetchFromRepo } from "@/lib/repo-fetch";
import {
  assertValidPhotoRecord,
  buildPhotoRecord,
  dateKeyFor,
  isValidTimeZone,
  MAX_IMAGE_BYTES,
  nextPhotoRecordKey,
  parsePhotoRecordKey,
  PHOTO_COLLECTION,
  photoRecordKey,
  type PhotoRecord,
} from "@/lib/photo-record";
import { buildPostText, graphemeLength, maxCaptionGraphemes, type PostCredit } from "./text";
import { photoKeyPath, photoPath } from "./urls";
import { log } from "@/lib/log";
import { photoPosted } from "@/lib/notify/producers-server";

const POST_COLLECTION = "app.bsky.feed.post";
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_ALT_GRAPHEMES = 1000;

/** A problem the user can fix or should be told about; `message` is shown to them. */
export class PhotoError extends Error {
  constructor(
    readonly code:
      | "invalid"
      | "already_posted"
      | "session_expired"
      | "not_found"
      | "forbidden"
      | "day_full"
      | "unavailable",
    message: string,
    readonly path?: string,
  ) {
    super(message);
  }
}

export type PhotoInput = {
  image: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  caption: string;
  alt: string;
  timeZone: string;
};

export async function agentFor(did: string): Promise<Agent> {
  let session: OAuthSession;
  try {
    const client = await getOAuthClient();
    session = await client.restore(did);
  } catch (err) {
    log.warn("Could not restore OAuth session", { did, err });
    throw new PhotoError("session_expired", "Your sign-in has expired. Please sign in again.");
  }
  if (await movedAway(did, session)) {
    // Its tokens are for the old PDS, which no longer takes writes for the
    // account. Signing in again goes to the new one and replaces them. No
    // sessions are ended here: another browser may already have signed in
    // again, and its new tokens are stored under the same DID.
    log.info("A member's account moved to another PDS since they signed in", { did });
    throw new PhotoError("session_expired", "Your account moved to a new server. Please sign in again.");
  }
  return new Agent(session);
}

/**
 * Whether `did` now lives on a different PDS from the one its stored
 * session is for: it moved since signing in. Looks the DID up without the
 * cache, so a move shows up straight away; writes are rare enough for that.
 * If the lookup fails, assumes it hasn't moved.
 */
async function movedAway(did: string, session: { getTokenInfo(refresh: boolean): Promise<{ aud: string }> }): Promise<boolean> {
  try {
    const [{ aud }, actor] = await Promise.all([session.getTokenInfo(false), resolveActor(did, { fresh: true })]);
    return actor !== null && new URL(aud).origin !== actor.pds.origin;
  } catch {
    return false;
  }
}

function errorName(err: unknown): string | undefined {
  const e = err as { error?: unknown } | null;
  return typeof e?.error === "string" ? e.error : undefined;
}

async function recordExists(agent: Agent, did: string, collection: string, rkey: string) {
  try {
    await agent.com.atproto.repo.getRecord({ repo: did, collection, rkey });
    return true;
  } catch (err) {
    if (errorName(err) === "RecordNotFound") return false;
    throw err;
  }
}

/** Lexicon byte limits (UTF-8), which can bind before the grapheme limits. */
const MAX_POST_TEXT_BYTES = 3000;
const MAX_CAPTION_BYTES = 3000;
const MAX_ALT_BYTES = 10_000;
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

/** The signed-in member: their handle, and their Fotolog name when it's their primary name. */
export type Identity = { did: string; handle: string | null; name: string | null };

/**
 * The user's current verified handle, looked up fresh rather than taken
 * from the session (the handle may have changed since sign-in). Falls back
 * to DID-based URLs if it can't be verified.
 */
export async function currentIdentity(user: CurrentUser): Promise<Identity> {
  const [actor, name] = await Promise.all([resolveActor(user.did), primaryName(user.did)]);
  return { did: user.did, handle: actor?.handle ?? null, name };
}

/** The page URL for a photo on `uploadDate`. */
export function photoUrlFor(identity: Identity, uploadDate: string): string {
  return `${baseUrl}${photoPath(identity, uploadDate)}`;
}

/**
 * Checks a photo before upload. `photoUrl` is the longest link the Bluesky
 * post could carry, and `credit` the uploader named in a group's post; both
 * bound the caption.
 */
export function validatePhotoInput(photoUrl: string, input: PhotoInput, credit?: PostCredit | null) {
  if (!ACCEPTED_TYPES.has(input.mimeType)) {
    throw new PhotoError("invalid", "Please choose a JPEG, PNG or WebP image.");
  }
  if (input.image.byteLength === 0 || input.image.byteLength > MAX_IMAGE_BYTES) {
    throw new PhotoError("invalid", "The image must be smaller than 1 MB.");
  }
  for (const n of [input.width, input.height]) {
    if (!Number.isInteger(n) || n < 1 || n > 10_000) {
      throw new PhotoError("invalid", "The image size looks wrong. Please try another photo.");
    }
  }
  if (!isValidTimeZone(input.timeZone)) {
    throw new PhotoError("invalid", "We couldn't tell your time zone. Please try again.");
  }
  const caption = input.caption.trim();
  const maxCaption = maxCaptionGraphemes(photoUrl, credit?.handle);
  if (graphemeLength(caption) > maxCaption) {
    throw new PhotoError("invalid", `Captions can be up to ${maxCaption} characters.`);
  }
  if (
    utf8Length(caption) > MAX_CAPTION_BYTES ||
    utf8Length(buildPostText(caption, photoUrl, credit).text) > MAX_POST_TEXT_BYTES
  ) {
    throw new PhotoError("invalid", "That caption is too long. Try a shorter one or fewer emoji.");
  }
  const alt = input.alt.trim();
  if (graphemeLength(alt) > MAX_ALT_GRAPHEMES || utf8Length(alt) > MAX_ALT_BYTES) {
    throw new PhotoError("invalid", `Alt text can be up to ${MAX_ALT_GRAPHEMES} characters.`);
  }
}

/** Most photos a group takes in one day, from all its members together. */
export const GROUP_DAILY_LIMIT = 50;

/**
 * The longest page URL a photo of `identity`'s could have: a group's later
 * photos of a day carry the full record key.
 */
export function longestPhotoUrl(identity: Identity, group: boolean): string {
  const date = "2000-01-01";
  return `${baseUrl}${group ? photoKeyPath(identity, photoRecordKey(date, 2)) : photoPath(identity, date)}`;
}

/** Where a group can't take a member's photo, and why. */
async function groupCheck(user: CurrentUser, groupDid: string): Promise<void> {
  const group = await getGroup(groupDid);
  if (!group || (await isBanned(groupDid))) throw new PhotoError("not_found", "That account isn't a group anymore.");
  if (groupDid !== user.did && (await membership(groupDid, user.did)) !== "member") {
    throw new PhotoError("forbidden", "Only members can post to this group.");
  }
}

/**
 * The record keys a group already has on `uploadDate`, and who posted each
 * (the group's own DID when it posted itself). Read from its repo, invalid
 * records included, since they hold their keys too.
 */
async function groupDay(
  agent: Agent,
  groupDid: string,
  uploadDate: string,
): Promise<{ rkey: string; sequence: number; uploader: string }[]> {
  // Keys sort by date then sequence, and listRecords pages downwards from
  // the cursor, so "<date>." (just above "<date>-99") starts at that day.
  const { data } = await agent.com.atproto.repo.listRecords({
    repo: groupDid,
    collection: PHOTO_COLLECTION,
    limit: 100,
    cursor: `${uploadDate}.`,
  });
  const day: { rkey: string; sequence: number; uploader: string }[] = [];
  for (const r of data.records) {
    const rkey = r.uri.split("/").pop() ?? "";
    const key = parsePhotoRecordKey(rkey);
    if (!key || key.uploadDate !== uploadDate) continue;
    const by = (r.value as { uploadedBy?: unknown }).uploadedBy;
    day.push({ rkey, sequence: key.sequence, uploader: typeof by === "string" ? by : groupDid });
  }
  return day;
}

/**
 * Posts today's photo for `user`: uploads the image, creates the Bluesky
 * post that shares it, then the com.foto-log.photo record. With `groupDid`,
 * posts it to that group's fotolog instead, from the group's account and
 * credited to `user`: each member once a day, up to GROUP_DAILY_LIMIT in
 * all. Returns the photo page path.
 */
export async function postPhoto(
  user: CurrentUser,
  input: PhotoInput,
  opts: { groupDid?: string } = {},
): Promise<string> {
  const now = new Date();
  // A group posting on its own takes the group's way too, so it shares the day's keys.
  const groupDid = opts.groupDid ?? ((await getGroup(user.did)) ? user.did : undefined);
  if (groupDid) await groupCheck(user, groupDid);
  const repo = groupDid ?? user.did;
  const uploadDate = isValidTimeZone(input.timeZone) ? dateKeyFor(now, input.timeZone) : "";
  // A member's photo on a group names them in the group's Bluesky post.
  const byMember = groupDid !== undefined && groupDid !== user.did;
  const [identity, uploader] = await Promise.all([
    currentIdentity({ did: repo, handle: null }),
    byMember ? currentIdentity(user) : null,
  ]);
  const credit: PostCredit | null = uploader?.handle ? { did: user.did, handle: uploader.handle } : null;
  validatePhotoInput(longestPhotoUrl(identity, Boolean(groupDid)), input, credit);

  let agent: Agent;
  try {
    agent = await agentFor(repo);
  } catch (err) {
    if (groupDid && groupDid !== user.did) {
      throw new PhotoError(
        "unavailable",
        "This group can't take photos right now. Its owner needs to sign in to foto-log as the group again.",
      );
    }
    throw err;
  }

  if (!groupDid) {
    const path = photoPath(identity, uploadDate);
    // One photo a day for now: the only possible key is -01.
    const firstKey = photoRecordKey(uploadDate, 1);
    const taken = await recordExists(agent, repo, PHOTO_COLLECTION, firstKey);
    const rkey = nextPhotoRecordKey(uploadDate, taken ? [1] : []);
    if (!rkey) {
      throw new PhotoError("already_posted", "You've already posted a photo today.", path);
    }
    await writePhoto(agent, repo, rkey, path, input, now);
    await photoPosted({ repo, rkey, postedBy: user.did, isGroup: false, at: now });
    return path;
  }

  const day = await groupDay(agent, groupDid, uploadDate);
  const mine = day.find((p) => p.uploader === user.did);
  if (mine) {
    throw new PhotoError("already_posted", "You've already posted to this group today.", photoKeyPath(identity, mine.rkey));
  }
  // Keys go up through the day, after every photo posted or being posted,
  // so key order stays upload order even after a delete.
  const claim = await claimGroupPost(groupDid, uploadDate, user.did, Math.max(0, ...day.map((p) => p.sequence)));
  if (claim === "busy") {
    throw new PhotoError("already_posted", "Your photo for this group is already being posted.");
  }
  if (claim === "full" || claim > GROUP_DAILY_LIMIT) {
    if (typeof claim === "number") await releaseGroupPost(groupDid, uploadDate, user.did);
    throw new PhotoError("day_full", `This group has had its ${GROUP_DAILY_LIMIT} photos today. Try again tomorrow.`);
  }
  try {
    const rkey = photoRecordKey(uploadDate, claim);
    const path = photoKeyPath(identity, rkey);
    await writePhoto(agent, repo, rkey, path, input, now, byMember ? { did: user.did, credit } : undefined);
    await photoPosted({ repo, rkey, postedBy: user.did, isGroup: true, at: now });
    return path;
  } finally {
    await releaseGroupPost(groupDid, uploadDate, user.did);
  }
}

/**
 * Uploads the image, then creates the Bluesky post and the photo record at
 * `rkey` in `repo`. If the record can't be written, deletes the post again.
 * With `by`, it's a member's photo on a group: the record names them, and
 * the post too when they have a handle.
 */
async function writePhoto(
  agent: Agent,
  repo: string,
  rkey: string,
  path: string,
  input: PhotoInput,
  now: Date,
  by?: { did: string; credit: PostCredit | null },
): Promise<void> {
  const uploadedBy = by?.did;
  const { data: upload } = await agent.com.atproto.repo.uploadBlob(input.image, {
    encoding: input.mimeType,
  });
  const aspectRatio = { width: input.width, height: input.height };
  const alt = input.alt.trim();
  const caption = input.caption.trim();
  const { text, facets } = buildPostText(caption, `${baseUrl}${path}`, by?.credit);

  const { data: post } = await agent.com.atproto.repo.createRecord({
    repo,
    collection: POST_COLLECTION,
    record: {
      $type: POST_COLLECTION,
      text,
      facets,
      createdAt: now.toISOString(),
      embed: {
        $type: "app.bsky.embed.images",
        images: [{ image: upload.blob, alt, aspectRatio }],
      },
    },
  });

  try {
    const sequence = parsePhotoRecordKey(rkey)?.sequence ?? 1;
    const { record } = buildPhotoRecord({
      post: { uri: post.uri, cid: post.cid },
      image: upload.blob,
      alt: alt || undefined,
      aspectRatio,
      caption: caption || undefined,
      now,
      timeZone: input.timeZone,
      sequence,
      uploadedBy,
    });
    // Noted first, so the credit holds even if the response is lost.
    if (uploadedBy) await recordGroupPost(repo, rkey, uploadedBy);
    // createRecord with an explicit key fails if the key exists, so two
    // uploads racing for the same key can't both succeed.
    const { data: created } = await agent.com.atproto.repo.createRecord({
      repo,
      collection: PHOTO_COLLECTION,
      rkey,
      record,
    });
    await updateIndex((index) => index.indexPhoto(repo, rkey, created.cid, record));
  } catch (err) {
    // The write may have succeeded with the response lost, or failed because
    // another upload took this key. Read back before deleting anything.
    let savedPostUri: string | undefined;
    let saved = false;
    try {
      const { data } = await agent.com.atproto.repo.getRecord({
        repo,
        collection: PHOTO_COLLECTION,
        rkey,
      });
      saved = true;
      savedPostUri = (data.value as { post?: { uri?: unknown } }).post?.uri as string | undefined;
    } catch (readErr) {
      if (errorName(readErr) !== "RecordNotFound") {
        log.error("Photo write outcome unknown; keeping the Bluesky post", {
          uri: post.uri,
          err,
          readErr,
        });
        throw err;
      }
    }
    if (savedPostUri === post.uri) return; // it was saved after all
    if (uploadedBy) {
      await forgetGroupPost(repo, rkey).catch((forgetErr) =>
        log.warn("Couldn't forget a group post that wasn't saved", { repo, rkey, forgetErr }),
      );
    }
    const postRkey = post.uri.split("/").pop()!;
    await agent.com.atproto.repo
      .deleteRecord({ repo, collection: POST_COLLECTION, rkey: postRkey })
      .catch((cleanupErr) =>
        log.error("Couldn't delete Bluesky post after failed photo write", {
          uri: post.uri,
          cleanupErr,
        }),
      );
    if (saved) {
      throw new PhotoError("already_posted", "A photo was just posted here. Please try again.", path);
    }
    throw err;
  }
}

/**
 * Whether `user` has posted on today's date in `timeZone`, and where. With
 * `groupDid`, whether they've posted to that group today.
 */
export async function todaysPhotoPath(
  user: CurrentUser,
  timeZone: string,
  groupDid?: string,
): Promise<string | null> {
  if (!isValidTimeZone(timeZone)) throw new PhotoError("invalid", "Unknown time zone.");
  const uploadDate = dateKeyFor(new Date(), timeZone);
  groupDid ??= (await getGroup(user.did)) ? user.did : undefined;
  if (groupDid) {
    await groupCheck(user, groupDid);
    const identity = await currentIdentity({ did: groupDid, handle: null });
    const agent = await agentFor(groupDid).catch(() => null);
    if (!agent) return null; // postPhoto says why
    const mine = (await groupDay(agent, groupDid, uploadDate)).find((p) => p.uploader === user.did);
    return mine ? photoKeyPath(identity, mine.rkey) : null;
  }
  const actor = await resolveActor(user.did);
  if (!actor) return null;
  const photo = await fetchPhoto(actor, photoRecordKey(uploadDate, 1));
  return photo ? photoPath(actor, uploadDate) : null;
}

export type StoredPhoto = { uri: string; cid: string; rkey: string; record: PhotoRecord };

/** Reads and validates a photo record straight from the owner's PDS. Null if missing or invalid. */
export async function fetchPhoto(actor: Actor, rkey: string): Promise<StoredPhoto | null> {
  const url = (pds: URL) => {
    const u = new URL("/xrpc/com.atproto.repo.getRecord", pds);
    u.searchParams.set("repo", actor.did);
    u.searchParams.set("collection", PHOTO_COLLECTION);
    u.searchParams.set("rkey", rkey);
    return u;
  };
  let body: { uri: string; cid: string; value: unknown };
  try {
    const { res } = await fetchFromRepo(actor, url);
    if (!res.ok) return null;
    body = await res.json();
  } catch (err) {
    log.warn("Couldn't read photo from PDS", { did: actor.did, rkey, err });
    return null;
  }
  try {
    const { jsonToLex } = await import("@atproto/lexicon");
    const record = jsonToLex(body.value);
    assertValidPhotoRecord(rkey, record);
    return { uri: body.uri, cid: body.cid, rkey, record };
  } catch (err) {
    log.warn("Invalid photo record", { uri: body.uri, err });
    return null;
  }
}

/**
 * Deletes `user`'s photo `rkey` and the Bluesky post that shares it, in one
 * atomic write. The record isn't validated: its owner can delete it whatever
 * it holds, and only its post link is read.
 */
export async function deletePhoto(user: CurrentUser, rkey: string): Promise<void> {
  const agent = await agentFor(user.did);
  let postUri: unknown;
  try {
    // The agent hands back the record already decoded, so it's read as is.
    const { data } = await agent.com.atproto.repo.getRecord({
      repo: user.did,
      collection: PHOTO_COLLECTION,
      rkey,
    });
    postUri = (data.value as { post?: { uri?: unknown } } | null)?.post?.uri;
  } catch (err) {
    if (errorName(err) === "RecordNotFound") {
      throw new PhotoError("not_found", "That photo doesn't exist anymore.");
    }
    throw err;
  }

  const DELETE = "com.atproto.repo.applyWrites#delete" as const;
  const writes: { $type: typeof DELETE; collection: string; rkey: string }[] = [
    { $type: DELETE, collection: PHOTO_COLLECTION, rkey },
  ];
  const postMatch =
    typeof postUri === "string" ? /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(postUri) : null;
  if (
    postMatch &&
    postMatch[1] === user.did &&
    isValidRecordKey(postMatch[2]) &&
    (await recordExists(agent, user.did, POST_COLLECTION, postMatch[2]))
  ) {
    writes.push({
      $type: DELETE,
      collection: POST_COLLECTION,
      rkey: postMatch[2],
    });
  }
  await agent.com.atproto.repo.applyWrites({ repo: user.did, writes });
  await updateIndex((index) => index.unindexPhoto(user.did, rkey));
  await forgetGroupPost(user.did, rkey).catch((err) =>
    log.warn("Couldn't forget a deleted group post", { did: user.did, rkey, err }),
  );
}

/**
 * Deletes `did`'s photo `rkey` after its Bluesky post `postRkey` was
 * deleted, using the member's stored sign-in. Only deletes the record if it
 * still shares that post, so a photo posted again at the same key stays.
 * Returns what happened; throws on a failure worth trying again. Leaves the
 * index to the caller.
 */
export async function deletePhotoAfterPost(
  did: string,
  rkey: string,
  postRkey: string,
): Promise<"deleted" | "gone" | "replaced" | "no_sign_in"> {
  let agent: Agent;
  try {
    agent = await agentFor(did);
  } catch {
    return "no_sign_in";
  }
  let current: { cid?: string; value: unknown };
  try {
    ({ data: current } = await agent.com.atproto.repo.getRecord({ repo: did, collection: PHOTO_COLLECTION, rkey }));
  } catch (err) {
    if (errorName(err) === "RecordNotFound") return "gone";
    throw err;
  }
  const postUri = (current.value as { post?: { uri?: unknown } } | null)?.post?.uri;
  if (postUri !== `at://${did}/${POST_COLLECTION}/${postRkey}` || !current.cid) return "replaced";
  // swapRecord: fails rather than delete a record that changed since it was read.
  await agent.com.atproto.repo.deleteRecord({
    repo: did,
    collection: PHOTO_COLLECTION,
    rkey,
    swapRecord: current.cid,
  });
  await forgetGroupPost(did, rkey).catch((err) =>
    log.warn("Couldn't forget a deleted group post", { did, rkey, err }),
  );
  return "deleted";
}

/**
 * Applies a change to the photo index. The index catches up from Jetstream
 * anyway, so a failure here only delays the change; it never fails the
 * write. Imported lazily: the index module imports this one.
 */
async function updateIndex(
  change: (index: typeof import("@/lib/photo-index-server")) => Promise<void>,
): Promise<void> {
  try {
    await change(await import("@/lib/photo-index-server"));
  } catch (err) {
    log.warn("Couldn't update the photo index; Jetstream will catch up", { err });
  }
}

/** Most listRecords pages to read for one listPhotos call, in case many records are invalid. */
const MAX_LIST_PAGES = 5;

/**
 * Lists `actor`'s photos straight from their PDS. Record keys start with the
 * date, so the default order is newest first. With `before`, only photos
 * older than that record key; with `after`, only newer ones, oldest first.
 * Records that don't validate are skipped, and further pages are read until
 * `limit` valid photos are found or the collection runs out.
 */
export async function listPhotos(
  owner: Actor,
  opts: { limit: number; before?: string; after?: string },
): Promise<StoredPhoto[]> {
  const { jsonToLex } = await import("@atproto/lexicon");
  const photos: StoredPhoto[] = [];
  // listRecords pages from the cursor: descending by key by default, or
  // ascending with reverse=true.
  let cursor = opts.after ?? opts.before;
  let actor = owner;
  for (let page = 0; page < MAX_LIST_PAGES && photos.length < opts.limit; page++) {
    const url = (pds: URL) => {
      const u = new URL("/xrpc/com.atproto.repo.listRecords", pds);
      u.searchParams.set("repo", actor.did);
      u.searchParams.set("collection", PHOTO_COLLECTION);
      u.searchParams.set("limit", String(opts.limit - photos.length));
      if (cursor) u.searchParams.set("cursor", cursor);
      if (opts.after) u.searchParams.set("reverse", "true");
      return u;
    };
    let body: { cursor?: string; records?: { uri: string; cid: string; value: unknown }[] };
    try {
      const fetched = await fetchFromRepo(actor, url);
      const res = fetched.res;
      actor = fetched.actor;
      if (!res.ok) break;
      body = await res.json();
    } catch (err) {
      log.warn("Couldn't list photos from PDS", { did: actor.did, err });
      break;
    }
    const records = body.records ?? [];
    for (const r of records) {
      const rkey = r.uri.split("/").pop() ?? "";
      try {
        const record = jsonToLex(r.value);
        assertValidPhotoRecord(rkey, record);
        photos.push({ uri: r.uri, cid: r.cid, rkey, record });
      } catch (err) {
        log.warn("Skipping invalid photo record", { uri: r.uri, err });
      }
    }
    if (records.length === 0 || !body.cursor || body.cursor === cursor) break;
    cursor = body.cursor;
  }
  return photos;
}

/**
 * Reads `actor`'s photo collection one page of 100 at a time, newest first,
 * calling `onPage` with each page's valid photos. Unlike listPhotos it throws
 * if a page can't be read, so a caller never mistakes a failure for the end.
 * Returns true if it reached the end, false if it stopped at `maxPages`.
 */
export async function scanPhotos(
  owner: Actor,
  maxPages: number,
  onPage: (photos: StoredPhoto[]) => Promise<void>,
): Promise<boolean> {
  const { jsonToLex } = await import("@atproto/lexicon");
  let cursor: string | undefined;
  let actor = owner;
  for (let page = 0; page < maxPages; page++) {
    const url = (pds: URL) => {
      const u = new URL("/xrpc/com.atproto.repo.listRecords", pds);
      u.searchParams.set("repo", actor.did);
      u.searchParams.set("collection", PHOTO_COLLECTION);
      u.searchParams.set("limit", "100");
      if (cursor) u.searchParams.set("cursor", cursor);
      return u;
    };
    const fetched = await fetchFromRepo(actor, url);
    const res = fetched.res;
    actor = fetched.actor;
    if (!res.ok) throw new Error(`listRecords failed with ${res.status}`);
    const body = (await res.json()) as { cursor?: string; records?: { uri: string; cid: string; value: unknown }[] };
    const records = body.records ?? [];
    const photos: StoredPhoto[] = [];
    for (const r of records) {
      const rkey = r.uri.split("/").pop() ?? "";
      try {
        const record = jsonToLex(r.value);
        assertValidPhotoRecord(rkey, record);
        photos.push({ uri: r.uri, cid: r.cid, rkey, record });
      } catch {
        // Not a valid photo: left out, so the index drops it too.
      }
    }
    await onPage(photos);
    if (records.length === 0 || !body.cursor || body.cursor === cursor) return true;
    cursor = body.cursor;
  }
  return false;
}

/**
 * Up to `count` photos on each side of `rkey`: `older` newest first,
 * `newer` oldest first. The first of each is the prev/next photo.
 */
export async function photoNeighbors(
  actor: Actor,
  rkey: string,
  count = 1,
): Promise<{ older: StoredPhoto[]; newer: StoredPhoto[] }> {
  const [older, newer] = await Promise.all([
    listPhotos(actor, { limit: count, before: rkey }),
    listPhotos(actor, { limit: count, after: rkey }),
  ]);
  return { older, newer };
}
