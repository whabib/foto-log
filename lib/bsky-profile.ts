import "server-only";
import { resolveActor } from "@/lib/identity";
import { log } from "@/lib/log";
import { thumbnailUrl } from "@/lib/photos/urls";
import { fetchFromRepo } from "@/lib/repo-fetch";
import { TtlCache } from "@/lib/ttl-cache";

/** What foto-log shows from an account's Bluesky profile. */
export type BlueskyProfile = { avatar: string | null; description: string | null };

const NONE: BlueskyProfile = { avatar: null, description: null };
const cache = new TtlCache<string, BlueskyProfile>(5 * 60_000, 2000);
// Failed reads (a slow or broken PDS) are remembered briefly, so lists don't wait on it every time.
const failed = new TtlCache<string, true>(60_000, 2000);

/** How long a page waits for a profile. It's only a fallback, so lists don't wait long. */
const DEADLINE_MS = 2500;

const PROFILE_COLLECTION = "app.bsky.actor.profile";
const CID_RE = /^[a-z0-9]{10,100}$/;

/**
 * The avatar and description in an `app.bsky.actor.profile` record's JSON,
 * each null if missing or malformed. The avatar is given as foto-log's own
 * thumbnail of the blob (Bluesky's CDN is the fallback if we can't serve it).
 */
export function profileFromRecord(did: string, value: unknown): BlueskyProfile {
  const v = (value ?? {}) as { avatar?: unknown; description?: unknown };
  const blob = (v.avatar ?? null) as { ref?: { $link?: unknown }; cid?: unknown; mimeType?: unknown } | null;
  // Current blobs carry ref.$link; older records have the legacy { cid, mimeType } form.
  const cid = blob?.ref?.$link ?? blob?.cid;
  const avatar =
    typeof cid === "string" && CID_RE.test(cid) && typeof blob?.mimeType === "string" && blob.mimeType.startsWith("image/")
      ? thumbnailUrl(did, cid)
      : null;
  const description = typeof v.description === "string" && v.description.trim() ? v.description.trim() : null;
  return { avatar, description };
}

/**
 * The account's profile photo and description from its Bluesky profile
 * (the `app.bsky.actor.profile` record), read from the account's own PDS
 * rather than Bluesky's AppView, so it works for accounts hosted anywhere.
 * Each is null if there's none or the record can't be read in time; a
 * failed read is remembered for a minute.
 */
export async function blueskyProfile(did: string): Promise<BlueskyProfile> {
  const hit = cache.get(did);
  if (hit) return hit.value;
  if (failed.get(did)) return NONE;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DEADLINE_MS);
  });
  try {
    const profile = await Promise.race([readProfile(did), deadline]);
    if (profile) {
      cache.set(did, profile);
      return profile;
    }
    log.warn("Couldn't read Bluesky profile record in time", { did });
  } catch (err) {
    log.warn("Couldn't read Bluesky profile record", { did, err });
  } finally {
    clearTimeout(timer);
  }
  failed.set(did, true);
  return NONE;
}

/** Reads the profile record; NONE if there isn't one. Throws if it can't be read. */
async function readProfile(did: string): Promise<BlueskyProfile> {
  const actor = await resolveActor(did);
  if (!actor) throw new Error("Couldn't resolve the account");
  const url = (pds: URL) => {
    const u = new URL("/xrpc/com.atproto.repo.getRecord", pds);
    u.searchParams.set("repo", did);
    u.searchParams.set("collection", PROFILE_COLLECTION);
    u.searchParams.set("rkey", "self");
    return u;
  };
  const { res } = await fetchFromRepo(actor, url);
  if (res.ok) {
    const body = (await res.json()) as { value?: unknown };
    return profileFromRecord(did, body.value);
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (res.status === 400 && body?.error === "RecordNotFound") return NONE;
  throw new Error(`PDS answered ${res.status}`);
}

/** The account's Bluesky profile photo URL, or null. See blueskyProfile. */
export async function blueskyAvatar(did: string): Promise<string | null> {
  return (await blueskyProfile(did)).avatar;
}
