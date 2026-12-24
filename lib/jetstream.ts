import { FRIEND_COLLECTION } from "@/lib/friends";
import { PHOTO_COLLECTION } from "@/lib/photo-record";

const POST_COLLECTION = "app.bsky.feed.post";

/**
 * Public Jetstream instances, filtered to foto-log photos, Friends/Favorites
 * records and Bluesky posts (for members' post deletes). The first is tried
 * first; the rest are fallbacks when it can't be reached. Override with
 * JETSTREAM_URL (one URL, or several separated by commas).
 *
 * Bluesky's four come first. The last two are microcosm's community
 * instances (https://www.microcosm.blue/), which read from microcosm's own
 * relays rather than Bluesky's, so new photos keep arriving if all of
 * Bluesky's are down (#151). Not jetstream1.us-east.fire.hose.cam: that one
 * reads Bluesky's relay, so it fails along with it.
 */
export const DEFAULT_JETSTREAM_URLS = [
  "wss://jetstream2.us-east.bsky.network/subscribe",
  "wss://jetstream1.us-east.bsky.network/subscribe",
  "wss://jetstream1.us-west.bsky.network/subscribe",
  "wss://jetstream2.us-west.bsky.network/subscribe",
  // microcosm, Montreal
  "wss://jetstream.fire.hose.cam/subscribe",
  // microcosm, Europe
  "wss://jetstream2.fr.hose.cam/subscribe",
];

/** The Jetstream URLs to try, in order: JETSTREAM_URL's if set, otherwise the defaults. */
export function jetstreamBases(override: string | undefined): string[] {
  const urls = (override ?? "").split(",").map((u) => u.trim()).filter(Boolean);
  return urls.length > 0 ? urls : DEFAULT_JETSTREAM_URLS;
}

/**
 * Reads the instances in order until one doesn't stall. `read` reads one
 * (told how many come after it) and says whether it stalled (true: try the
 * next), or returns null to stop without reading (out of time). Returns the
 * last instance read, or null.
 */
export async function readFirstWorking(
  bases: string[],
  read: (base: string, instancesAfter: number) => Promise<boolean | null>,
): Promise<string | null> {
  let last: string | null = null;
  for (const [i, base] of bases.entries()) {
    const stalled = await read(base, bases.length - 1 - i);
    if (stalled === null) break;
    last = base;
    if (!stalled) break;
  }
  return last;
}

/**
 * Time held back for each instance after the one being read, so that a run
 * of silent stalls (each waiting out the idle timeout) still leaves every
 * backup a turn within one catch-up. A healthy instance gets past the saved
 * cursor within a second or two of connecting.
 */
export const INSTANCE_RESERVE_MS = 5_000;

/**
 * How long one instance may read: the time left, less a reserve for each
 * instance after it, but never less than one reserve (or more than the time
 * left). Running out of it without getting past the cursor counts as a stall.
 */
export function instanceTimeLimit(timeLeftMs: number, instancesAfter: number): number {
  return Math.min(timeLeftMs, Math.max(INSTANCE_RESERVE_MS, timeLeftMs - instancesAfter * INSTANCE_RESERVE_MS));
}

export function jetstreamUrl(base: string, cursorUs: number | null): string {
  const url = new URL(base);
  url.searchParams.set("wantedCollections", PHOTO_COLLECTION);
  url.searchParams.append("wantedCollections", FRIEND_COLLECTION);
  url.searchParams.append("wantedCollections", POST_COLLECTION);
  if (cursorUs !== null) url.searchParams.set("cursor", String(cursorUs));
  return url.toString();
}

/** A change to a com.foto-log.photo record, from one Jetstream event. */
export type PhotoChange =
  /** `created`: a new record, not an update to one; only new photos notify (#136). */
  | { kind: "put"; did: string; rkey: string; cid: string; record: unknown; created: boolean }
  | { kind: "delete"; did: string; rkey: string };

type JetstreamEvent = {
  did?: unknown;
  time_us?: unknown;
  kind?: unknown;
  commit?: {
    operation?: unknown;
    collection?: unknown;
    rkey?: unknown;
    cid?: unknown;
    record?: unknown;
  };
};

/** The event's time in microseconds, which is also its replay cursor, or null. */
export function eventTimeUs(event: unknown): number | null {
  const t = (event as JetstreamEvent | null)?.time_us;
  return typeof t === "number" && Number.isSafeInteger(t) && t > 0 ? t : null;
}

/** The photo change in a Jetstream event, or null for anything else. The record still needs validating. */
export function photoChange(event: unknown): PhotoChange | null {
  const e = event as JetstreamEvent | null;
  if (e?.kind !== "commit" || typeof e.did !== "string" || !e.commit) return null;
  const { operation, collection, rkey, cid, record } = e.commit;
  if (collection !== PHOTO_COLLECTION || typeof rkey !== "string") return null;
  if (operation === "delete") return { kind: "delete", did: e.did, rkey };
  if ((operation === "create" || operation === "update") && typeof cid === "string" && record) {
    return { kind: "put", did: e.did, rkey, cid, record, created: operation === "create" };
  }
  return null;
}

/**
 * A change to a com.foto-log.friend record, from one Jetstream event. `did`
 * is the list's owner and `rkey` the friend's DID.
 */
export type FriendChange =
  | { kind: "put"; did: string; rkey: string; record: unknown }
  | { kind: "delete"; did: string; rkey: string };

/** The Friends/Favorites change in a Jetstream event, or null for anything else. The record still needs validating. */
export function friendChange(event: unknown): FriendChange | null {
  const e = event as JetstreamEvent | null;
  if (e?.kind !== "commit" || typeof e.did !== "string" || !e.commit) return null;
  const { operation, collection, rkey, record } = e.commit;
  if (collection !== FRIEND_COLLECTION || typeof rkey !== "string") return null;
  if (operation === "delete") return { kind: "delete", did: e.did, rkey };
  if ((operation === "create" || operation === "update") && record) return { kind: "put", did: e.did, rkey, record };
  return null;
}

/** The DID whose identity (handle or PDS) changed, for an identity event; null otherwise. */
export function identityChange(event: unknown): string | null {
  const e = event as JetstreamEvent | null;
  return e?.kind === "identity" && typeof e.did === "string" ? e.did : null;
}

/** The deleted Bluesky post in a Jetstream event, or null for anything else. */
export function postDelete(event: unknown): { did: string; rkey: string } | null {
  const e = event as JetstreamEvent | null;
  if (e?.kind !== "commit" || typeof e.did !== "string" || !e.commit) return null;
  const { operation, collection, rkey } = e.commit;
  if (operation !== "delete" || collection !== POST_COLLECTION || typeof rkey !== "string") return null;
  return { did: e.did, rkey };
}
