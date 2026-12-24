import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/auth";
import { renderAbout } from "@/lib/about-text";
import { primaryNames } from "@/lib/fotolog-name-server";
import { isMember, isOnList } from "@/lib/friends-server";
import { allEntries, type Guestbook, type GuestbookEntry } from "@/lib/guestbook/entries";
import { getGuestbook, mayReply, notAllowedMessage } from "@/lib/guestbook/server";
import { memberPageLook } from "@/lib/member-settings";
import { resolveMemberPage } from "@/lib/member-resolve-server";
import { getMemberImages } from "@/lib/member-profile-server";
import { pickShownProfile } from "@/lib/member-profile";
import { fallbackProfile, shownAvatars } from "@/lib/shown-profile-server";
import { getMemberSettings } from "@/lib/member-settings-server";
import { accountModeration, entriesModeration, photosModeration } from "@/lib/moderation-server";
import { type Moderation, NO_MODERATION } from "@/lib/moderation";
import { getGroup, isGroupPostBy, memberCount, membership, type Group, type MembershipStatus } from "@/lib/groups-server";
import { resolveActor } from "@/lib/identity";
import { isValidDateKey, parsePhotoRecordKey, photoRecordKey } from "@/lib/photo-record";
import { railWindow } from "@/lib/photos/rail";
import { fetchPhoto, listPhotos, photoNeighbors, type StoredPhoto } from "@/lib/photos/server";
import { memberImageUrl, type MemberRef } from "@/lib/photos/urls";
import { issueViewToken } from "@/lib/views-server";
import { log } from "@/lib/log";

export const RECENT_PHOTOS = 6;

/** The record key a photo page's segment names: a date (its first photo) or a full key. */
function keyForSegment(segment: string): string | null {
  if (isValidDateKey(segment)) return photoRecordKey(segment, 1);
  return parsePhotoRecordKey(segment) ? segment : null;
}

/** A group page's extras: the group, its size, and where the viewer stands. */
export type GroupInfo = Group & { members: number; viewer: MembershipStatus | null };

/** A member's About Me (or their profile's bio), as safe HTML to show. */
export type ShownAbout = { html: string; source: "foto-log" | "bio" };

/**
 * Everything the member page needs. Without `date`, the center photo is the
 * newest one. `date` is a day (its first photo) or a full record key, for a
 * group's later photos of a day. Returns null if the actor can't be
 * resolved, or if `date` is given and has no photo. Cached per request, so
 * metadata and the page share one load.
 */
export const loadMemberPage = cache(async (actorParam: string, date?: string) => {
  const key = date === undefined ? null : keyForSegment(date);
  if (date !== undefined && !key) return null;
  const owner = await resolveMemberPage(actorParam, date ? `/${date}` : "", true);
  if (!owner) return null;
  const removed = await accountModeration(owner.did);
  if (removed.action === "hide") {
    // Only a notice: none of the fotolog's photos, text or images.
    return { removed: true as const, owner, values: removed.values, signedIn: (await getCurrentUser()) !== null };
  }

  const [recent, dayPhoto, settings, profile, user, images, group] = await Promise.all([
    listPhotos(owner, { limit: RECENT_PHOTOS }),
    key ? fetchPhoto(owner, key) : Promise.resolve(null),
    getMemberSettings(owner.did),
    fallbackProfile(owner),
    getCurrentUser(),
    getMemberImages(owner),
    getGroup(owner.did),
  ]);
  if (date && !dayPhoto) return null;
  const photo = date ? dayPhoto : (recent[0] ?? null);

  let older: StoredPhoto | null = null;
  let newer: StoredPhoto | null = null;
  let rail = recent;
  if (photo && !date) {
    // The newest photo: nothing newer, and the next one in the list is older.
    older = recent[1] ?? null;
  } else if (photo) {
    // Enough on each side to fill the rail around this photo if it's older
    // than the newest few.
    const around = await photoNeighbors(owner, photo.rkey, RECENT_PHOTOS - 1);
    older = around.older[0] ?? null;
    newer = around.newer[0] ?? null;
    rail = railWindow(recent, photo, around.newer, around.older, RECENT_PHOTOS);
  }

  // Other members' pages offer to add them to, or remove them from, the viewer's list.
  const onList = user && user.did !== owner.did ? isOnList(user.did, owner.did) : null;
  // Only members can be added; anyone else gets an invite instead.
  const ownerIsMember = onList ? isMember(owner.did) : null;
  const guestbook = photo ? await withEntryModeration(await withAuthorNames(await getGuestbook(owner.did, photo.record.post.uri))) : null;
  // Labels on the center photo and the rail's photos (their posts, records and the account).
  const shownPhotos = [...(photo ? [photo] : []), ...rail];
  const moderation = await photosModeration(
    shownPhotos.map((p) => ({ did: owner.did, postUri: p.record.post.uri, recordUri: p.uri })),
  ).catch((err) => {
    log.warn("Couldn't load photo moderation", { did: owner.did, err });
    return new Map<string, Moderation>();
  });
  const photoModeration = photo ? (moderation.get(photo.uri) ?? NO_MODERATION) : NO_MODERATION;
  const railModeration = Object.fromEntries(rail.map((p) => [p.rkey, moderation.get(p.uri)?.action ?? "none"]));
  // Why the viewer can't sign an open guestbook, if they can't.
  const signBlocked =
    guestbook && user && !guestbook.closed && !(await mayReply(guestbook, owner.did, user.did))
      ? notAllowedMessage(guestbook)
      : null;

  const onViewerList = onList ? await onList : null;
  const canAdd = ownerIsMember ? await ownerIsMember : false;

  const [groupInfo, uploader] = await Promise.all([
    group
      ? Promise.all([memberCount(group.did), user ? membership(group.did, user.did) : null]).then(
          ([members, viewer]): GroupInfo => ({ ...group, members, viewer }),
        )
      : null,
    photo ? creditFor(owner.did, photo) : null,
  ]);

  const shown = pickShownProfile(images, profile, (cid) => memberImageUrl(owner.did, cid));
  const about: ShownAbout | null = shown.about ? { html: renderAbout(shown.about), source: shown.about.source } : null;
  const isOwner = user?.did === owner.did;
  return {
    removed: false as const,
    owner,
    photoModeration,
    railModeration,
    onViewerList,
    canAdd,
    guestbook,
    look: memberPageLook(settings, owner),
    images,
    avatar: shown.avatar,
    about,
    photo,
    recent: rail,
    older,
    newer,
    isOwner,
    // The owner's own visits don't count as views, and neither do views of a removed photo.
    viewToken: photo && !isOwner && photoModeration.action !== "hide" ? issueViewToken(owner.did, photo.rkey) : null,
    signedIn: user !== null,
    signBlocked,
    group: groupInfo,
    uploader,
  };
});

/**
 * Who a group's photo is credited to: its uploadedBy, but only when
 * foto-log posted it for that member, since anyone writing to the group's
 * repo could put any DID there.
 */
async function creditFor(groupDid: string, photo: StoredPhoto): Promise<MemberRef | null> {
  const by = photo.record.uploadedBy;
  if (!by) return null;
  const ok = await isGroupPostBy(groupDid, photo.rkey, by).catch(() => false);
  return ok ? uploaderOf(by) : null;
}

/** Who posted a group's photo: their handle and primary name, or just their DID. */
async function uploaderOf(did: string): Promise<MemberRef> {
  try {
    const [actor, names] = await Promise.all([resolveActor(did), primaryNames([did])]);
    return { did, handle: actor?.handle ?? null, name: names.get(did) ?? null };
  } catch (err) {
    log.warn("Couldn't look up a photo's uploader", { did, err });
    return { did, handle: null };
  }
}

/**
 * Adds each guestbook author's primary Fotolog name, and shows their
 * foto-log profile photo where they set one, replies included, without
 * touching the cached entries.
 */
async function withAuthorNames(guestbook: Guestbook): Promise<Guestbook> {
  if (guestbook.entries.length === 0) return guestbook;
  const authors = new Map(Array.from(allEntries(guestbook.entries), (e) => [e.author.did, e.author.avatar] as const));
  const dids = [...authors.keys()];
  const [names, avatars] = await Promise.all([
    primaryNames(dids).catch((err) => {
      log.warn("Couldn't load guestbook names", { err });
      return new Map<string, string>();
    }),
    shownAvatars(dids, authors).catch((err) => {
      log.warn("Couldn't load guestbook profile photos", { err });
      return authors;
    }),
  ]);
  const named = (entries: GuestbookEntry[]): GuestbookEntry[] =>
    entries.map((e) => ({
      ...e,
      author: {
        ...e.author,
        ...(names.has(e.author.did) ? { name: names.get(e.author.did) } : {}),
        avatar: avatars.get(e.author.did) ?? null,
      },
      replies: named(e.replies),
    }));
  return { ...guestbook, entries: named(guestbook.entries) };
}

/**
 * Applies foto-log's saved labels and admin overrides to guestbook entries,
 * on top of the labels the AppView already sent with them: a removed entry
 * is dropped with its replies, and a covered one is marked.
 */
async function withEntryModeration(guestbook: Guestbook): Promise<Guestbook> {
  if (guestbook.entries.length === 0) return guestbook;
  const all = Array.from(allEntries(guestbook.entries), (e) => ({ uri: e.uri, did: e.author.did }));
  const moderation = await entriesModeration(all).catch((err) => {
    log.warn("Couldn't load guestbook moderation", { err });
    return new Map<string, Moderation>();
  });
  const apply = (entries: GuestbookEntry[]): GuestbookEntry[] =>
    entries.flatMap((e) => {
      const m = moderation.get(e.uri);
      const action = m?.action === "hide" ? "hide" : m?.action === "blur" || e.covered ? "blur" : "none";
      if (action === "hide") return [];
      return [{ ...e, covered: action === "blur", replies: apply(e.replies) }];
    });
  const entries = apply(guestbook.entries);
  return { ...guestbook, entries };
}
