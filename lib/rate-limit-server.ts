import "server-only";
import { createHmac } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { secret } from "@/lib/config";
import { getDb } from "@/lib/db";
import { rateLimitHit } from "@/lib/db/schema";

/** At most `max` actions in `seconds`. */
export type RateWindow = { max: number; seconds: number };

/**
 * Limits per action (issue #8). Each one is generous for a person and stops
 * a script. Sign-in is per IP address, since it happens before we know who
 * someone is; the others are per member.
 */
export const RATE_LIMITS = {
  /** Starting a sign-in: each one resolves a handle and calls the account's server. */
  signIn: [
    { max: 20, seconds: 600 },
    { max: 100, seconds: 86_400 },
  ],
  /** Posting a photo, for yourself or a group; failed tries count too. */
  upload: [
    { max: 20, seconds: 3_600 },
    { max: 60, seconds: 86_400 },
  ],
  /** Signing a guestbook or replying to an entry. */
  guestbook: [
    { max: 10, seconds: 600 },
    { max: 100, seconds: 86_400 },
  ],
} satisfies Record<string, RateWindow[]>;

export type RateBucket = keyof typeof RATE_LIMITS;

/** How long rows are kept: the longest window of any bucket. */
export const RATE_LIMIT_RETENTION_MS =
  Math.max(...Object.values(RATE_LIMITS).flatMap((w) => w.map((x) => x.seconds))) * 1000;

/** A keyed hash of who acted (an IP address or a DID), per bucket. */
export function rateLimitKey(bucket: RateBucket, who: string): string {
  return createHmac("sha256", secret("COOKIE_SECRET", "dev-cookie-secret-do-not-use-in-prod"))
    .update(`rate:${bucket}:${who}`)
    .digest("base64url");
}

/** Whether one more action now would go over any of `windows`, given the times of earlier ones. */
export function wouldExceed(earlier: Date[], windows: RateWindow[], now: Date): boolean {
  return windows.some(
    ({ max, seconds }) => earlier.filter((at) => at.getTime() > now.getTime() - seconds * 1000).length >= max,
  );
}

/**
 * Counts an action by `who` in `bucket`, or returns false without counting
 * it if it would go over a limit. The check and the insert run under a
 * transaction-scoped advisory lock on the bucket and key, so a burst of
 * requests at once is admitted one at a time and can't pass a limit.
 */
export async function takeRateLimit(bucket: RateBucket, who: string, now = new Date()): Promise<boolean> {
  const windows: RateWindow[] = RATE_LIMITS[bucket];
  const longest = Math.max(...windows.map((w) => w.seconds));
  const key = rateLimitKey(bucket, who);
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rate-limit:${bucket}:${key}`}, 0))`);
    const rows = await tx
      .select({ at: rateLimitHit.at })
      .from(rateLimitHit)
      .where(
        and(
          eq(rateLimitHit.bucket, bucket),
          eq(rateLimitHit.key, key),
          gte(rateLimitHit.at, new Date(now.getTime() - longest * 1000)),
        ),
      );
    if (wouldExceed(rows.map((r) => r.at), windows, now)) return false;
    await tx.insert(rateLimitHit).values({ bucket, key, at: now });
    return true;
  });
}

/** Deletes rows older than any window. Run by the index tick. */
export async function pruneRateLimitHits(now = new Date()): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(now.getTime() - RATE_LIMIT_RETENTION_MS);
  const deleted = await db
    .delete(rateLimitHit)
    .where(sql`${rateLimitHit.at} < ${cutoff}`)
    .returning({ id: rateLimitHit.id });
  return deleted.length;
}
