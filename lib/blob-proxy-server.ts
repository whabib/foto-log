import "server-only";
import { HIDE_VALUES } from "@/lib/moderation";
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
 * Whether the image shouldn't be served because of moderation: the account
 * is hidden (checked fresh, since canServeBlobsOf's answer is cached for a
 * minute on each instance), the photo is removed now, or it was removed
 * and has since left the index (moderation_removed_image; an indexed photo
 * using the image is judged by its current version instead). Not cached: only asked when the CDN misses, which
 * keeps a removal from refilling the CDN after it was invalidated.
 */
export async function isRemovedImage(did: string, cid: string): Promise<boolean> {
  const pool = await getPool();
  const { rows } = await pool.query<{ removed: boolean }>(
    `SELECT
       EXISTS (SELECT 1 FROM hidden_member WHERE did = $1)
       OR EXISTS (
         SELECT 1 FROM photo_index p JOIN flagged_photo f ON f.did = p.did AND f.rkey = p.rkey
         WHERE p.did = $1 AND p.image_cid = $2 AND f.hide
       )
       OR EXISTS (
         SELECT 1 FROM moderation_removed_image r
         WHERE r.did = $1 AND r.cid = $2
           AND NOT EXISTS (SELECT 1 FROM photo_index p WHERE p.did = r.did AND p.image_cid = r.cid)
           AND NOT EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = r.subject AND o.action = 'show')
           AND (
             EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = r.subject AND o.action = 'hide')
             OR EXISTS (
               SELECT 1 FROM moderation_label l
               WHERE l.uri = r.subject AND NOT l.neg AND (l.exp IS NULL OR l.exp > now())
                 AND l.val IN (${HIDE_VALUES.map((v) => `'${v}'`).join(", ")})
             )
           )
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
