import "server-only";
import { cookies } from "next/headers";
import { isProduction } from "@/lib/config";
import { sign, unsign } from "@/lib/crypto";
import { resolveActor } from "@/lib/identity";
import { log } from "@/lib/log";
import { type PdsDeleteFailure, pdsDeleteFailure } from "@/lib/pds-account-delete";
import { FOTO_LOG_PDS_URL } from "@/lib/pds-handles-server";
import { postToPds } from "@/lib/safe-fetch";

/*
 * Deleting a pds.foto-log.com account itself, through the PDS's own flow
 * (issue #121): com.atproto.server.requestAccountDelete emails a code to
 * the account's address, then com.atproto.server.deleteAccount takes the
 * DID, the password and that code. foto-log needs no admin rights for it.
 *
 * The PDS refuses requestAccountDelete to OAuth sessions ("OAuth
 * credentials are not supported for this endpoint"), whatever their scope,
 * so foto-log's sign-in can't ask for the code. The person's password can:
 * it makes a short session with createSession, asks for the code with it,
 * and ends it. deleteAccount needs the password anyway. Passwords are never
 * stored or logged.
 */

export type PdsDeleteResult = { ok: true } | { ok: false; failure: PdsDeleteFailure };

/** The longest password sent on to the PDS; its own limit is lower. */
const MAX_PASSWORD_LENGTH = 1024;

async function failureOf(res: Response, what: string, did: string): Promise<PdsDeleteResult> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const error = typeof data.error === "string" ? data.error : null;
  const failure = pdsDeleteFailure({ status: res.status, error });
  if (failure === "other") log.warn(`${what} on the PDS failed`, { did, status: res.status, error });
  return { ok: false, failure };
}

/**
 * Runs `fn` with an access token from a session made with `did`'s
 * password, and ends the session afterwards. A wrong password, or a PDS
 * that can't be reached, is a failure without calling `fn`.
 */
async function withPasswordSession(
  did: string,
  password: string,
  fn: (accessJwt: string) => Promise<PdsDeleteResult>,
): Promise<PdsDeleteResult> {
  if (!password || password.length > MAX_PASSWORD_LENGTH) return { ok: false, failure: "password" };
  let session: { accessJwt: string; refreshJwt: string };
  try {
    const res = await postToPds(new URL("/xrpc/com.atproto.server.createSession", FOTO_LOG_PDS_URL), {
      identifier: did,
      password,
    });
    if (!res.ok) return failureOf(res, "createSession", did);
    const data = (await res.json()) as { accessJwt?: unknown; refreshJwt?: unknown; did?: unknown };
    if (typeof data.accessJwt !== "string" || typeof data.refreshJwt !== "string" || data.did !== did) {
      log.warn("createSession on the PDS gave an unexpected answer", { did });
      return { ok: false, failure: "other" };
    }
    session = { accessJwt: data.accessJwt, refreshJwt: data.refreshJwt };
  } catch (err) {
    log.warn("Couldn't reach the PDS to make a session", { did, err });
    return { ok: false, failure: "other" };
  }
  try {
    return await fn(session.accessJwt);
  } catch (err) {
    log.warn("Couldn't reach the PDS with a password session", { did, err });
    return { ok: false, failure: "other" };
  } finally {
    await postToPds(new URL("/xrpc/com.atproto.server.deleteSession", FOTO_LOG_PDS_URL), undefined, {
      authorization: `Bearer ${session.refreshJwt}`,
    })
      .then((res) => res.body?.cancel())
      .catch((err) => log.warn("Ending a password session on the PDS failed", { did, err }));
  }
}

/** Whether `did`'s account is hosted on pds.foto-log.com, by its DID document. False if that can't be told. */
export async function isHostedOnFotoLogPds(did: string): Promise<boolean> {
  const actor = await resolveActor(did).catch(() => null);
  return actor !== null && actor.pds.origin === FOTO_LOG_PDS_URL;
}

/** Whether `password` is `did`'s password on pds.foto-log.com. */
export async function checkPdsPassword(did: string, password: string): Promise<PdsDeleteResult> {
  return withPasswordSession(did, password, async () => ({ ok: true }));
}

/** Has pds.foto-log.com email `did` a code for deleting their account. */
export async function requestPdsAccountDeleteCode(did: string, password: string): Promise<PdsDeleteResult> {
  return withPasswordSession(did, password, async (accessJwt) => {
    const res = await postToPds(
      new URL("/xrpc/com.atproto.server.requestAccountDelete", FOTO_LOG_PDS_URL),
      undefined,
      { authorization: `Bearer ${accessJwt}` },
    );
    if (!res.ok) return failureOf(res, "requestAccountDelete", did);
    await res.body?.cancel();
    log.info("Account delete code requested", { did });
    return { ok: true };
  });
}

/**
 * Deletes `did`'s account on pds.foto-log.com, with its password and the
 * emailed code (normalized). The PDS removes the repository, its images
 * (from the blobs bucket) and the handle, and tells the network the account
 * is gone.
 */
export async function deletePdsAccount(did: string, password: string, code: string): Promise<PdsDeleteResult> {
  if (!password || password.length > MAX_PASSWORD_LENGTH) return { ok: false, failure: "password" };
  try {
    const res = await postToPds(new URL("/xrpc/com.atproto.server.deleteAccount", FOTO_LOG_PDS_URL), {
      did,
      password,
      token: code,
    });
    if (!res.ok) return failureOf(res, "deleteAccount", did);
    await res.body?.cancel();
    log.info("Account deleted on the PDS", { did });
    return { ok: true };
  } catch (err) {
    log.warn("Couldn't reach the PDS to delete an account", { did, err });
    return { ok: false, failure: "other" };
  }
}

// "__Host-" cookies must be Secure, so dev (plain http) uses a plain name.
const PENDING_COOKIE = isProduction ? "__Host-fotolog_pds_delete" : "fotolog_pds_delete";

/**
 * Marks this browser as the one finishing the delete of `did`'s
 * pds.foto-log.com account, after their foto-log was deleted but the
 * account wasn't, so /goodbye can offer to try again. Only in Route
 * Handlers and Server Functions.
 */
export async function rememberPendingPdsDelete(did: string): Promise<void> {
  (await cookies()).set(PENDING_COOKIE, sign(did), {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    path: "/",
    maxAge: 24 * 60 * 60,
  });
}

/** The account whose delete this browser can still finish, if any. */
export async function pendingPdsDeleteDid(): Promise<string | null> {
  const raw = (await cookies()).get(PENDING_COOKIE)?.value;
  return raw ? unsign(raw) : null;
}

/** Forgets the pending delete. Only in Route Handlers and Server Functions. */
export async function forgetPendingPdsDelete(): Promise<void> {
  (await cookies()).delete(PENDING_COOKIE);
}
