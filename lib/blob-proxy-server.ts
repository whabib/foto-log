import "server-only";
import { getPool } from "@/lib/db";
import { TtlCache } from "@/lib/ttl-cache";

/**
 * How long an answer is reused. Pages load many images per member (a
 * directory has thumbnails and avatars), and each cold image asks; a ban or
 * deletion on this instance drops the answer at once (forgetBlobAccess), and
 * on other instances takes at most this long.
 */
const ACCESS_TTL_MS = 60_000;
const answers = new TtlCache<string, boolean>(ACCESS_TTL_MS, 10_000);
const inFlight = new Map<string, Promise<boolean>>();

async function lookUp(did: string): Promise<boolean> {
  const pool = await getPool();
  const { rows } = await pool.query<{ ok: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM member WHERE did = $1)
       OR EXISTS (SELECT 1 FROM photo_index WHERE did = $1)
       OR EXISTS (SELECT 1 FROM member_settings WHERE did = $1)
     )
     AND NOT EXISTS (SELECT 1 FROM hidden_member WHERE did = $1)
     AND NOT EXISTS (SELECT 1 FROM closed_member WHERE did = $1) AS ok`,
    [did],
  );
  return rows[0]?.ok === true;
}

/**
 * Whether the image proxy may serve blobs from `did`'s repo: they're a
 * foto-log member (signed in, have indexed photos or page settings) who
 * isn't banned and hasn't deleted their foto-log. Keeps the proxy from
 * serving any ATProto account's blobs. One query per DID, shared by
 * concurrent requests and reused for a minute.
 */
export async function canServeBlobsOf(did: string): Promise<boolean> {
  const hit = answers.get(did);
  if (hit) return hit.value;
  const pending = inFlight.get(did);
  if (pending) return pending;
  const p = lookUp(did)
    .then((ok) => {
      // Not if it was forgotten while the query ran (a ban, say).
      if (inFlight.get(did) === p) answers.set(did, ok);
      return ok;
    })
    .finally(() => {
      if (inFlight.get(did) === p) inFlight.delete(did);
    });
  inFlight.set(did, p);
  return p;
}

/**
 * Whether `cid` is the image of a photo of `did`'s that a moderation label
 * or an admin removed. Not cached: it's one indexed lookup, and only asked
 * when the CDN misses.
 */
export async function isRemovedImage(did: string, cid: string): Promise<boolean> {
  const pool = await getPool();
  const { rows } = await pool.query<{ removed: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM photo_index p JOIN flagged_photo f ON f.did = p.did AND f.rkey = p.rkey
       WHERE p.did = $1 AND p.image_cid = $2 AND f.hide
     ) AS removed`,
    [did, cid],
  );
  return rows[0]?.removed === true;
}

/** Drops the cached answer for `did`, after a ban or a deleted foto-log. */
export function forgetBlobAccess(did: string): void {
  answers.delete(did);
  inFlight.delete(did);
}
