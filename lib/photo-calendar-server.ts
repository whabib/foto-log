import "server-only";
import { getPool } from "@/lib/db";

/** A photo as the calendar shows it. */
export type CalendarPhoto = {
  rkey: string;
  uploadDate: string;
  imageCid: string;
  alt: string;
  /** What moderation labels do to it (flagged_photo). */
  moderation: "none" | "blur" | "hide";
};

/**
 * `did`'s photos on the days from `from` to `to` (inclusive, "YYYY-MM-DD"),
 * by day and then record key, from foto-log's photo index.
 */
export async function photosBetween(did: string, from: string, to: string): Promise<CalendarPhoto[]> {
  const pool = await getPool();
  const { rows } = await pool.query<{
    rkey: string;
    upload_date: string;
    image_cid: string;
    alt: string | null;
    hide: boolean | null;
  }>(
    `SELECT p.rkey, p.upload_date, p.image_cid, p.alt, f.hide FROM photo_index p
     LEFT JOIN flagged_photo f ON f.did = p.did AND f.rkey = p.rkey
     WHERE p.did = $1 AND p.upload_date >= $2 AND p.upload_date <= $3
     ORDER BY p.upload_date, p.rkey`,
    [did, from, to],
  );
  return rows.map((r) => ({
    rkey: r.rkey,
    uploadDate: r.upload_date,
    imageCid: r.image_cid,
    alt: r.alt ?? "",
    moderation: r.hide === null ? "none" : r.hide ? "hide" : "blur",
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
