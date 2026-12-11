import { isValidDid, isValidRecordKey } from "@atproto/syntax";
import * as Friend from "@/lib/lexicon/types/com/foto-log/friend";

export const FRIEND_COLLECTION = "com.foto-log.friend";

/** The most members a Friends/Favorites list can hold, so a full list can always be read and shown. */
export const MAX_FRIENDS = 2_500;

/** How many friends' photos the member page's right column shows. */
export const FRIEND_CARDS = 6;

/** The handle every new member starts their Friends/Favorites with. */
export const STARTER_FRIEND = "foto-log.com";

/**
 * The record key for `did` on a Friends/Favorites list: the DID itself, so
 * each member can be on a list only once. Null for DIDs that can't be a
 * record key (a did:web with a port, for example).
 */
export function friendRecordKey(did: string): string | null {
  return isValidDid(did) && isValidRecordKey(did) ? did : null;
}

/** The friend's DID from a com.foto-log.friend record, or null if the record is invalid. */
export function friendFromRecord(rkey: string, record: unknown): string | null {
  return friendEntryFromRecord(rkey, record)?.did ?? null;
}

/** One entry of a Friends/Favorites list: who, and when they were added. */
export type FriendEntry = { did: string; createdAt: Date };

/**
 * The friend's DID and when they were added, from a com.foto-log.friend
 * record, or null if the record is invalid.
 */
export function friendEntryFromRecord(rkey: string, record: unknown): FriendEntry | null {
  const result = Friend.validateRecord(record);
  if (!result.success) return null;
  const { subject, createdAt } = result.value;
  if (subject !== rkey || !friendRecordKey(subject)) return null;
  const at = new Date(createdAt);
  return { did: subject, createdAt: Number.isNaN(at.getTime()) ? new Date(0) : at };
}

/**
 * A friend's newest photo, sorted for the right column. `createdAt` is when
 * it was uploaded.
 */
export type FriendCard = {
  did: string;
  handle: string | null;
  /** Their Fotolog name, when it's their primary name. */
  name?: string | null;
  path: string;
  thumbnail: string;
  alt: string;
  createdAt: string;
};

/** One row of the full Friends/Favorites page: the friend, and their newest photo if they have one. */
export type FriendRow = { did: string; handle: string | null; name?: string | null; latest: FriendCard | null };

export type FriendSort = "handle" | "recent";

export function parseFriendSort(value: unknown): FriendSort {
  return value === "recent" ? "recent" : "handle";
}

/**
 * Sorts the full list: by handle (members without a verified handle last,
 * by DID), or by newest photo with friends who have none last, by handle.
 */
export function sortFriends(rows: FriendRow[], sort: FriendSort): FriendRow[] {
  const byName = (a: FriendRow, b: FriendRow) => {
    const an = a.name ?? a.handle;
    const bn = b.name ?? b.handle;
    if (an && bn) return an.localeCompare(bn);
    if (an || bn) return an ? -1 : 1;
    return a.did.localeCompare(b.did);
  };
  const time = (r: FriendRow) => {
    const t = r.latest ? Date.parse(r.latest.createdAt) : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  return [...rows].sort((a, b) => (sort === "recent" ? time(b) - time(a) || byName(a, b) : byName(a, b)));
}

/** The `count` friends with the newest photos, newest first. Friends without photos are left out. */
export function newestCards(cards: (FriendCard | null)[], count: number): FriendCard[] {
  return cards
    .filter((c): c is FriendCard => c !== null && !Number.isNaN(Date.parse(c.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, count);
}

/** "23 minutes ago", as the original Fotolog showed it. */
export function timeAgo(iso: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  const units: [number, string][] = [
    [365 * 24 * 3600, "year"],
    [30 * 24 * 3600, "month"],
    [7 * 24 * 3600, "week"],
    [24 * 3600, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(seconds / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}
