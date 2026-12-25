import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { bannedMember, member, photoIndex, photoView, viewToken } from "@/lib/db/schema";
import { randomId, sign, unsign } from "@/lib/crypto";
import type { IndexedPhoto } from "@/lib/photo-index-server";
import { hourBucket, parseViewPayload, tokenTiming, type ViewClaim, VIEW_TOKEN_TTL_MS, viewPayload } from "@/lib/views";

/** A signed, single-use token the photo page sends back to count one view of the photo. */
export function issueViewToken(did: string, rkey: string, now = Date.now()): string {
  return sign(viewPayload({ did, rkey, issuedAt: now, nonce: randomId().slice(0, 22) }));
}

export type ViewResult = "counted" | "invalid" | "early" | "expired" | "reused" | "unknown";

/**
 * Counts one view from a token, if the token is genuine, in its time
 * window, unused, and names a photo in the index.
 */
export async function recordView(token: string, now = Date.now()): Promise<ViewResult> {
  const payload = token.length <= 512 ? unsign(token) : null;
  const claim: ViewClaim | null = payload ? parseViewPayload(payload) : null;
  if (!claim) return "invalid";
  const timing = tokenTiming(claim.issuedAt, now);
  if (timing) return timing;
  const db = await getDb();
  const bucket = hourBucket(now);
  const expiresAt = new Date(claim.issuedAt + VIEW_TOKEN_TTL_MS);
  // One statement: claim the token (shared by every instance, so it counts
  // once), then count the view only if the claim was new and the photo is in
  // the index. The index row is locked, so this can't interleave with
  // deleting the photo or the account: either the delete waits for this
  // count and then removes it, or this sees the photo is gone.
  const { rows } = await db.execute<{ claimed: number; counted: number }>(sql`
    WITH claimed AS (
      INSERT INTO ${viewToken} (nonce, expires_at) VALUES (${claim.nonce}, ${expiresAt})
      ON CONFLICT (nonce) DO NOTHING
      RETURNING 1
    ), counted AS (
      INSERT INTO ${photoView} (member_did, photo_rkey, view_hour, impressions)
      SELECT ${claim.did}, ${claim.rkey}, ${bucket}, 1
      WHERE EXISTS (SELECT 1 FROM claimed)
        AND EXISTS (
          SELECT 1 FROM ${photoIndex} WHERE ${photoIndex.did} = ${claim.did} AND ${photoIndex.rkey} = ${claim.rkey} FOR SHARE
        )
      ON CONFLICT (member_did, photo_rkey, view_hour) DO UPDATE SET impressions = ${photoView.impressions} + 1
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM claimed)::int AS claimed, (SELECT count(*) FROM counted)::int AS counted`);
  const [{ claimed, counted }] = rows;
  if (!claimed) return "reused";
  return counted ? "counted" : "unknown";
}

/** Deletes used view tokens that have expired; they couldn't count again anyway. */
export async function pruneViewTokens(): Promise<number> {
  const db = await getDb();
  const result = await db.execute(sql`DELETE FROM ${viewToken} WHERE ${viewToken.expiresAt} < now()`);
  return result.rowCount ?? 0;
}

/** How many rows each admin report shows. */
export const REPORT_ROWS = 50;

export type PhotoViews = {
  did: string;
  rkey: string;
  handle: string | null;
  name: string | null;
  imageCid: string;
  uploadDate: string;
  views: number;
  banned: boolean;
};

export type MemberViews = {
  did: string;
  handle: string | null;
  name: string | null;
  photos: number;
  views: number;
  banned: boolean;
};

type PhotoRow = {
  did: string;
  rkey: string;
  handle: string | null;
  name: string | null;
  image_cid: string;
  upload_date: string;
  views: string | number;
  banned: boolean;
};

function toPhotoViews(r: PhotoRow): PhotoViews {
  return {
    did: r.did,
    rkey: r.rkey,
    handle: r.handle,
    name: r.name,
    imageCid: r.image_cid,
    uploadDate: r.upload_date,
    views: Number(r.views),
    banned: r.banned,
  };
}

/** The most viewed photos, all time or since `since` (compared with each hour's start). */
export async function viewsByPhoto(since: Date | null, limit = REPORT_ROWS): Promise<PhotoViews[]> {
  const db = await getDb();
  const window = since ? sql`AND v.view_hour >= ${since}` : sql``;
  const { rows } = await db.execute<PhotoRow>(sql`
    SELECT v.member_did AS did, v.photo_rkey AS rkey, m.handle,
      CASE WHEN m.show_fotolog_name THEN m.fotolog_name END AS name,
      p.image_cid, p.upload_date, SUM(v.impressions) AS views,
      EXISTS (SELECT 1 FROM ${bannedMember} b WHERE b.did = v.member_did) AS banned
    FROM ${photoView} v
    JOIN ${photoIndex} p ON p.did = v.member_did AND p.rkey = v.photo_rkey
    LEFT JOIN ${member} m ON m.did = v.member_did
    WHERE TRUE ${window}
    GROUP BY v.member_did, v.photo_rkey, m.handle, m.show_fotolog_name, m.fotolog_name, p.image_cid, p.upload_date
    ORDER BY views DESC, v.member_did, v.photo_rkey
    LIMIT ${limit}`);
  return rows.map(toPhotoViews);
}

/** The members whose photos were viewed most, all time. */
export async function viewsByMember(limit = REPORT_ROWS): Promise<MemberViews[]> {
  const db = await getDb();
  const { rows } = await db.execute<{
    did: string;
    handle: string | null;
    name: string | null;
    photos: string | number;
    views: string | number;
    banned: boolean;
  }>(sql`
    SELECT v.member_did AS did, m.handle,
      CASE WHEN m.show_fotolog_name THEN m.fotolog_name END AS name,
      COUNT(DISTINCT v.photo_rkey) AS photos, SUM(v.impressions) AS views,
      EXISTS (SELECT 1 FROM ${bannedMember} b WHERE b.did = v.member_did) AS banned
    FROM ${photoView} v
    JOIN ${photoIndex} p ON p.did = v.member_did AND p.rkey = v.photo_rkey
    LEFT JOIN ${member} m ON m.did = v.member_did
    GROUP BY v.member_did, m.handle, m.show_fotolog_name, m.fotolog_name
    ORDER BY views DESC, v.member_did
    LIMIT ${limit}`);
  return rows.map((r) => ({
    did: r.did,
    handle: r.handle,
    name: r.name,
    photos: Number(r.photos),
    views: Number(r.views),
    banned: r.banned,
  }));
}

/** The home page's day: midnight to midnight in New York time. */
export const HOME_TIME_ZONE = "America/New_York";

type IndexedRow = {
  did: string;
  rkey: string;
  name: string | null;
  image_cid: string;
  alt: string | null;
  caption: string | null;
  upload_date: string;
  created_at: string | Date;
};

function toIndexed(r: IndexedRow): IndexedPhoto & { name: string | null } {
  return {
    did: r.did,
    rkey: r.rkey,
    name: r.name,
    imageCid: r.image_cid,
    alt: r.alt,
    caption: r.caption,
    uploadDate: r.upload_date,
    createdAt: new Date(r.created_at),
  };
}

/** The start of today in {@link HOME_TIME_ZONE}, as SQL, `daysAgo` days back. */
function dayStart(daysAgo: number) {
  return sql`((date_trunc('day', now() AT TIME ZONE ${HOME_TIME_ZONE}) - make_interval(days => ${daysAgo})) AT TIME ZONE ${HOME_TIME_ZONE})`;
}

/**
 * The Photo of the Day: the photo with the most views yesterday (New York
 * time), from a member who isn't banned. Null when nothing was viewed.
 */
export async function photoOfTheDay(): Promise<(IndexedPhoto & { name: string | null }) | null> {
  const db = await getDb();
  const { rows } = await db.execute<IndexedRow>(sql`
    SELECT p.did, p.rkey, CASE WHEN m.show_fotolog_name THEN m.fotolog_name END AS name,
      p.image_cid, p.alt, p.caption, p.upload_date, p.created_at
    FROM (
      SELECT v.member_did, v.photo_rkey, SUM(v.impressions) AS views
      FROM ${photoView} v
      WHERE v.view_hour >= ${dayStart(1)} AND v.view_hour < ${dayStart(0)}
      GROUP BY v.member_did, v.photo_rkey
    ) top
    JOIN ${photoIndex} p ON p.did = top.member_did AND p.rkey = top.photo_rkey
    JOIN ${member} m ON m.did = p.did
    WHERE NOT EXISTS (SELECT 1 FROM hidden_member h WHERE h.did = p.did)
      AND NOT EXISTS (SELECT 1 FROM flagged_photo f WHERE f.did = p.did AND f.rkey = p.rkey)
    ORDER BY top.views DESC, p.created_at DESC
    LIMIT 1`);
  return rows[0] ? toIndexed(rows[0]) : null;
}

/**
 * The fotologs with the most views in the last 24 hours, most first, each
 * with its newest photo. Views are stored by the hour, so "the last 24 hours"
 * starts at the top of the hour 24 hours ago and can cover up to 25 hours. When fewer than `limit` fotologs were viewed in that
 * time, the rest of the list is filled with the most viewed fotologs of all
 * time, each fotolog at most once. Members who are banned are left out.
 */
export async function mostViewedFotologs(
  limit: number,
  now = Date.now(),
): Promise<(IndexedPhoto & { name: string | null })[]> {
  const db = await getDb();
  const since = hourBucket(now - 24 * 60 * 60 * 1000);
  const { rows } = await db.execute<IndexedRow>(sql`
    SELECT newest.* FROM (
      SELECT v.member_did,
        COALESCE(SUM(v.impressions) FILTER (WHERE v.view_hour >= ${since}), 0) AS recent,
        SUM(v.impressions) AS total
      FROM ${photoView} v
      GROUP BY v.member_did
    ) top
    JOIN LATERAL (
      SELECT p.did, p.rkey, CASE WHEN m.show_fotolog_name THEN m.fotolog_name END AS name,
        p.image_cid, p.alt, p.caption, p.upload_date, p.created_at
      FROM ${photoIndex} p
      JOIN ${member} m ON m.did = p.did
      WHERE p.did = top.member_did AND p.created_at <= now() + interval '5 minutes'
        AND NOT EXISTS (SELECT 1 FROM flagged_photo f WHERE f.did = p.did AND f.rkey = p.rkey)
      ORDER BY p.created_at DESC
      LIMIT 1
    ) newest ON TRUE
    WHERE NOT EXISTS (SELECT 1 FROM hidden_member h WHERE h.did = top.member_did)
    ORDER BY top.recent DESC, top.total DESC, newest.created_at DESC
    LIMIT ${limit}`);
  return rows.map(toIndexed);
}
