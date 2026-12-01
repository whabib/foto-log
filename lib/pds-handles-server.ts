import "server-only";
import { eq } from "drizzle-orm";
import { isNameHeld } from "@/lib/account-delete-server";
import { getDb } from "@/lib/db";
import { member } from "@/lib/db/schema";
import { didForName, memberName, setFotologName } from "@/lib/fotolog-name-server";
import { nameForHandleLabel, PDS_HANDLE_SUFFIX, pdsHandleLabel } from "@/lib/fotolog-name";
import { log } from "@/lib/log";
import { fetchFromPds, postToPds as safePost } from "@/lib/safe-fetch";

/** foto-log's own PDS, where `name.foto-log.com` accounts live. */
export const FOTO_LOG_PDS_URL = "https://pds.foto-log.com";

/**
 * The DID of the pds.foto-log.com account with handle `label.foto-log.com`,
 * or null if there's none. Asks the PDS itself, which knows its own
 * accounts even before DNS or the network has caught up. Throws if the PDS
 * can't be reached, so callers can refuse rather than guess.
 */
export async function pdsAccountForLabel(label: string): Promise<string | null> {
  const url = new URL("/xrpc/com.atproto.identity.resolveHandle", FOTO_LOG_PDS_URL);
  url.searchParams.set("handle", `${label}${PDS_HANDLE_SUFFIX}`);
  const res = await fetchFromPds(url);
  // The PDS answers 400 "Unable to resolve handle" for handles it doesn't have.
  if (res.status === 400) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok) throw new Error(`resolveHandle on the PDS failed: ${res.status}`);
  const body = (await res.json()) as { did?: unknown };
  return typeof body.did === "string" ? body.did : null;
}

/** Whether an OAuth session's account lives on pds.foto-log.com. */
export async function isOnFotoLogPds(session: { getTokenInfo(refresh: boolean): Promise<{ aud: string }> }): Promise<boolean> {
  try {
    const { aud } = await session.getTokenInfo(false);
    return new URL(aud).origin === FOTO_LOG_PDS_URL;
  } catch {
    return false;
  }
}

/**
 * Who holds `label.foto-log.com`: the PDS's account with that handle, or a
 * foto-log member last seen with it. The second covers accounts the PDS
 * won't resolve, like deactivated ones, as long as they've signed in to
 * foto-log once. Throws if the PDS can't be reached.
 */
export async function holderOfPdsHandle(label: string): Promise<string | null> {
  const onPds = await pdsAccountForLabel(label);
  if (onPds) return onPds;
  const db = await getDb();
  const [row] = await db
    .select({ did: member.did })
    .from(member)
    .where(eq(member.handle, `${label}${PDS_HANDLE_SUFFIX}`))
    .limit(1);
  return row?.did ?? null;
}

/**
 * Whether the PDS's own handle rules accept `label.foto-log.com`: length,
 * its reserved words (a long list, e.g. "ftp") and its slur filter. There's
 * no public endpoint for this, so it asks createAccount with an invalid
 * invite code: the PDS checks the handle before the invite and the code
 * before anything is created, so the answer is either a handle error or
 * "invalid invite code" (handle fine). Only done while the PDS requires
 * invites, so it can't create an account. Returns the PDS's reason, null
 * if the handle is acceptable, or throws if it can't tell.
 */
export async function pdsHandleRuleProblem(label: string): Promise<string | null> {
  const describe = await fetchFromPds(new URL("/xrpc/com.atproto.server.describeServer", FOTO_LOG_PDS_URL));
  const server = (await describe.json().catch(() => null)) as { inviteCodeRequired?: unknown } | null;
  if (!describe.ok || server?.inviteCodeRequired !== true) throw new Error("PDS doesn't require invites; won't probe");
  const res = await safePost(new URL("/xrpc/com.atproto.server.createAccount", FOTO_LOG_PDS_URL), {
    handle: `${label}${PDS_HANDLE_SUFFIX}`,
    email: "invite-check@foto-log.com",
    password: crypto.randomUUID(),
    inviteCode: "foto-log-invite-check-not-a-code",
  });
  const body = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
  if (res.ok) throw new Error("createAccount unexpectedly succeeded");
  if (body?.error === "InvalidInviteCode") return null;
  if (body?.error === "InvalidHandle" || body?.error === "HandleNotAvailable" || body?.error === "UnsupportedDomain") {
    return typeof body.message === "string" ? `pds.foto-log.com won't accept it: ${body.message}.` : "pds.foto-log.com won't accept it.";
  }
  throw new Error(`Unexpected createAccount answer: ${res.status} ${String(body?.error)}`);
}

/**
 * For a `name.foto-log.com` account signing in: whether its handle's name
 * already belongs to a different foto-log member as their Fotolog name (or
 * is held for a member who deleted their foto-log). Such an account can't
 * sign in until it changes its handle. Returns the clashing name, or null.
 */
export async function pdsHandleClash(did: string, handle: string | null): Promise<string | null> {
  const label = pdsHandleLabel(handle);
  const name = label ? nameForHandleLabel(label) : null;
  if (!name) return null;
  const holder = await didForName(name);
  if (holder && holder !== did) return name;
  if (await isNameHeld(name, did)) return name;
  return null;
}

/**
 * Gives a `name.foto-log.com` account the Fotolog name `name`, if it has
 * no name yet and `name` is a valid Fotolog name (labels with hyphens
 * aren't). Their page is then /@name. Failures are logged, not thrown: the
 * member can still use foto-log by their handle.
 */
export async function claimPdsHandleName(did: string, handle: string | null): Promise<void> {
  const label = pdsHandleLabel(handle);
  const name = label ? nameForHandleLabel(label) : null;
  if (!name) return;
  if ((await memberName(did)).name) return;
  const result = await setFotologName(did, name);
  if (!result.ok) log.warn("Couldn't give a foto-log.com account its Fotolog name", { did, name, reason: result.message });
}
