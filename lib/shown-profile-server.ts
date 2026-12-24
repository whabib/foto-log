import "server-only";
import { type BlueskyProfile, blueskyProfile } from "@/lib/bsky-profile";
import { getPool } from "@/lib/db";
import { isFotoLogPds } from "@/lib/handle-host";
import { type Actor, resolveActor } from "@/lib/identity";
import { type MemberImages, pickShownProfile, type ShownProfile } from "@/lib/member-profile";
import { getMemberImages } from "@/lib/member-profile-server";
import { memberImageUrl } from "@/lib/photos/urls";
import { log } from "@/lib/log";

/**
 * The profile foto-log falls back on for an account's photo and About Me:
 * its Bluesky profile (read from its own PDS), or null for accounts on pds.foto-log.com, which get
 * no fallbacks.
 */
export async function fallbackProfile(actor: Actor): Promise<BlueskyProfile | null> {
  return isFotoLogPds(actor.pds) ? null : blueskyProfile(actor.did);
}

/**
 * A member's profile photo and About Me as foto-log shows them: what they
 * set on foto-log, else the fallback profile's. Pass `images` if they've
 * been read already.
 */
export async function shownProfile(actor: Actor, images?: MemberImages): Promise<ShownProfile> {
  const [own, fallback] = await Promise.all([images ?? getMemberImages(actor), fallbackProfile(actor)]);
  return pickShownProfile(own, fallback, (cid) => memberImageUrl(actor.did, cid));
}

/**
 * Profile photos for a list of accounts, by DID: each member's foto-log
 * photo as last seen, else their profile's avatar (none for accounts on
 * pds.foto-log.com). Null where there's none. `known` gives profile avatars
 * already at hand (from a Bluesky thread, say), so they aren't fetched again.
 */
export async function shownAvatars(
  dids: readonly string[],
  known?: ReadonlyMap<string, string | null>,
): Promise<Map<string, string | null>> {
  const unique = [...new Set(dids)];
  const own = new Map<string, string>();
  if (unique.length > 0) {
    try {
      const pool = await getPool();
      const { rows } = await pool.query<{ did: string; avatar_cid: string }>(
        `SELECT did, avatar_cid FROM member WHERE did = ANY($1) AND avatar_cid IS NOT NULL`,
        [unique],
      );
      for (const r of rows) own.set(r.did, memberImageUrl(r.did, r.avatar_cid));
    } catch (err) {
      log.warn("Couldn't load profile photos", { err });
    }
  }
  const avatars = await Promise.all(
    unique.map(async (did): Promise<string | null> => {
      const mine = own.get(did);
      if (mine) return mine;
      const fallback = known?.has(did) ? (known.get(did) ?? null) : (await blueskyProfile(did)).avatar;
      if (!fallback) return null;
      // Accounts on foto-log's own PDS get no fallback, so it's shown only once the host is known.
      const actor = await resolveActor(did).catch(() => null);
      return actor && !isFotoLogPds(actor.pds) ? fallback : null;
    }),
  );
  return new Map(unique.map((did, i) => [did, avatars[i]]));
}

/** One account's profile photo, as in lists. See shownAvatars. */
export async function shownAvatar(did: string): Promise<string | null> {
  return (await shownAvatars([did])).get(did) ?? null;
}
