import "server-only";
import { eq } from "drizzle-orm";
import { isClosed } from "@/lib/account-delete-server";
import { isBanned } from "@/lib/bans-server";
import { getDb } from "@/lib/db";
import { member, memberSettings, photoIndex } from "@/lib/db/schema";

/**
 * Whether the image proxy may serve blobs from `did`'s repo: they're a
 * foto-log member (signed in, have indexed photos or page settings) who
 * isn't banned and hasn't deleted their foto-log. Keeps the proxy from
 * serving any ATProto account's blobs.
 */
export async function canServeBlobsOf(did: string): Promise<boolean> {
  const db = await getDb();
  const [known, banned, closed] = await Promise.all([
    Promise.all([
      db.select({ did: member.did }).from(member).where(eq(member.did, did)).limit(1),
      db.select({ did: photoIndex.did }).from(photoIndex).where(eq(photoIndex.did, did)).limit(1),
      db.select({ did: memberSettings.did }).from(memberSettings).where(eq(memberSettings.did, did)).limit(1),
    ]).then((results) => results.some((rows) => rows.length > 0)),
    isBanned(did),
    isClosed(did),
  ]);
  return known && !banned && !closed;
}
