import "server-only";
import { getPool } from "@/lib/db";
import { photosModeration } from "@/lib/moderation-server";
import { PHOTO_COLLECTION } from "@/lib/photo-record";

/** A photo as the calendar shows it. */
export type CalendarPhoto = {
  rkey: string;
  uploadDate: string;
  imageCid: string;
  alt: string;
  /** What moderation labels do to it (photosModeration). */
  moderation: "none" | "blur" | "hide";
};

/**
 * `did`'s photos on the days from `from` to `to` (inclusive, "YYYY-MM-DD"),
 * by day and then record key, from foto-log's photo index. Throws if their moderation can't be checked.
 */
export async function photosBetween(did: string, from: string, to: string): Promise<CalendarPhoto[]> {
  const pool = await getPool();
  const { rows } = await pool.query<{
    rkey: string;
    upload_date: string;
    image_cid: string;
    alt: string | null;
    cid: string;
    post_rkey: string | null;
    post_cid: string | null;
  }>(
    `SELECT p.rkey, p.upload_date, p.image_cid, p.alt, p.cid, p.post_rkey, p.post_cid FROM photo_index p
     WHERE p.did = $1 AND p.upload_date >= $2 AND p.upload_date <= $3
     ORDER BY p.upload_date, p.rkey`,
    [did, from, to],
  );
  const recordUri = (rkey: string) => `at://${did}/${PHOTO_COLLECTION}/${rkey}`;
  const moderation = await photosModeration(
    rows.map((r) => ({
      did,
      recordUri: recordUri(r.rkey),
      recordCid: r.cid,
      postUri: r.post_rkey ? `at://${did}/app.bsky.feed.post/${r.post_rkey}` : null,
      postCid: r.post_cid,
    })),
  );
  return rows.map((r) => ({
    rkey: r.rkey,
    uploadDate: r.upload_date,
    imageCid: r.image_cid,
    alt: r.alt ?? "",
    moderation: moderation.get(recordUri(r.rkey))?.action ?? "none",
  }));
}

/** The first and last days `did` has photos on, or null if none. */
export async function photoDayRange(did: string): Promise<{ first: string; last: string } | null> {
  const pool = await getPool();
  const { rows } = await pool.query<{ first: string | null; last: string | null }>(
    `SELECT min(upload_date) AS first, max(upload_date) AS last FROM photo_index WHERE did = $1`,
    [did],
  );
  const { first, last } = rows[0] ?? {};
  return first && last ? { first, last } : null;
}
