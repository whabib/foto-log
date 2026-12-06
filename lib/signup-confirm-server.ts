import "server-only";
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import { cookies } from "next/headers";
import { isProduction } from "@/lib/config";
import { decrypt, encrypt, sign, unsign } from "@/lib/crypto";
import { getDb, withLock } from "@/lib/db";
import { pdsSignup } from "@/lib/db/schema";
import { log } from "@/lib/log";
import { resolveActor } from "@/lib/identity";
import { FOTO_LOG_PDS_URL } from "@/lib/pds-handles-server";
import { postToPds } from "@/lib/safe-fetch";
import { emailError, normalizeConfirmationCode, resendWait, UNCONFIRMED_DAYS, unconfirmedDeadline } from "@/lib/signup";
import { accountEmailConfirmed, deleteUnconfirmedAccount } from "@/lib/signup-server";

/*
 * Email confirmation for accounts made at foto-log.com/signup (issue #123).
 *
 * The PDS sends the confirmation email itself (com.atproto.server.
 * requestEmailConfirmation), with a code that lasts 15 minutes, and keeps
 * the account's "email confirmed" state. Asking for a code, confirming and
 * changing the address all need the account's own session, so the refresh
 * token createAccount returned is kept, encrypted, in pds_signup until the
 * email is confirmed. Until then the account can't sign in to foto-log, and
 * after UNCONFIRMED_DAYS it's deleted from the PDS, freeing its name.
 */

// "__Host-" cookies must be Secure, so dev (plain http) uses a plain name.
const PENDING_COOKIE = isProduction ? "__Host-fotolog_signup" : "fotolog_signup";
const pendingCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: "lax" as const,
  path: "/",
  maxAge: UNCONFIRMED_DAYS * 24 * 60 * 60,
};

/**
 * Marks this browser as the one confirming `did`'s email, so /signup/confirm
 * knows whose code it is. Set after sign-up, and when an unconfirmed account
 * signs in. Only in Route Handlers and Server Functions.
 */
export async function rememberPendingSignup(did: string): Promise<void> {
  (await cookies()).set(PENDING_COOKIE, sign(did), pendingCookieOptions);
}

/** The account this browser is confirming, if any. */
export async function pendingSignupDid(): Promise<string | null> {
  const raw = (await cookies()).get(PENDING_COOKIE)?.value;
  return raw ? unsign(raw) : null;
}

/** Forgets the account this browser was confirming. Only in Route Handlers and Server Functions. */
export async function forgetPendingSignup(): Promise<void> {
  (await cookies()).delete(PENDING_COOKIE);
}

async function signupRow(did: string) {
  const db = await getDb();
  const [row] = await db.select().from(pdsSignup).where(eq(pdsSignup.did, did)).limit(1);
  return row ?? null;
}

export type PendingSignup = {
  did: string;
  handle: string;
  email: string | null;
  createdAt: Date;
  deadline: Date;
  confirmed: boolean;
  /** Seconds until another code may be sent. */
  resendWait: number;
};

/** The sign-up `did` made, for /signup/confirm, or null if it isn't one. */
export async function pendingSignup(did: string): Promise<PendingSignup | null> {
  const row = await signupRow(did);
  if (!row) return null;
  return {
    did: row.did,
    handle: row.handle,
    email: row.email,
    createdAt: row.createdAt,
    deadline: unconfirmedDeadline(row.createdAt),
    confirmed: row.emailConfirmedAt !== null,
    resendWait: resendWait(row.confirmationSentAt),
  };
}

const sessionLock = (did: string) => `pds-signup-session:${did}`;

/** Records that `did`'s email is confirmed and drops its stored session. Call only while holding sessionLock(did). */
async function markConfirmed(did: string): Promise<void> {
  const db = await getDb();
  await db
    .update(pdsSignup)
    .set({ emailConfirmedAt: new Date(), email: null, session: null, confirmationSentAt: null })
    .where(and(eq(pdsSignup.did, did), isNull(pdsSignup.emailConfirmedAt)));
  log.info("Email confirmed for a new account", { did });
}

/** markConfirmed, taking the account's lock, so no refresh can store a token after the cleanup. */
async function markConfirmedLocked(did: string): Promise<void> {
  await withLock(sessionLock(did), () => markConfirmed(did));
}

class NoSessionError extends Error {}

type AccountInfo = { email: string | null; emailConfirmed: boolean; confirmationSentAt: Date | null };

/**
 * Runs `fn` with a fresh access token for `did`'s unconfirmed account,
 * refreshing (and storing) its refresh token first. One at a time per
 * account, since each refresh replaces the token.
 */
async function withAccountSession<T>(did: string, fn: (accessJwt: string, info: AccountInfo) => Promise<T>): Promise<T> {
  return withLock(sessionLock(did), async () => {
    const row = await signupRow(did);
    if (!row?.session) throw new NoSessionError("No stored session");
    const context = `pds-signup:${did}`;
    const res = await postToPds(new URL("/xrpc/com.atproto.server.refreshSession", FOTO_LOG_PDS_URL), undefined, {
      authorization: `Bearer ${decrypt(row.session, context)}`,
    });
    const data = (await res.json().catch(() => ({}))) as {
      accessJwt?: unknown;
      refreshJwt?: unknown;
      email?: unknown;
      emailConfirmed?: unknown;
      error?: unknown;
    };
    if (!res.ok || typeof data.accessJwt !== "string" || typeof data.refreshJwt !== "string") {
      log.warn("Couldn't refresh a new account's session", { did, status: res.status, error: data.error ?? null });
      throw new NoSessionError("Session refresh failed");
    }
    const db = await getDb();
    await db.update(pdsSignup).set({ session: encrypt(data.refreshJwt, context) }).where(eq(pdsSignup.did, did));
    return fn(data.accessJwt, {
      email: typeof data.email === "string" ? data.email : null,
      emailConfirmed: data.emailConfirmed === true,
      confirmationSentAt: row.confirmationSentAt,
    });
  });
}

type PdsResult = { ok: true } | { ok: false; status: number; error: string | null; message: string };

async function pdsPost(path: string, accessJwt: string, body?: unknown): Promise<PdsResult> {
  const res = await postToPds(new URL(path, FOTO_LOG_PDS_URL), body, { authorization: `Bearer ${accessJwt}` });
  if (res.ok) return { ok: true };
  const data = (await res.json().catch(() => ({}))) as { error?: unknown; message?: unknown };
  return {
    ok: false,
    status: res.status,
    error: typeof data.error === "string" ? data.error : null,
    message: typeof data.message === "string" ? data.message : "",
  };
}

export type ConfirmResult = { ok: true } | { ok: false; message: string };

const TRY_AGAIN = "Something went wrong. Please try again in a minute.";

async function requestCode(did: string, accessJwt: string): Promise<ConfirmResult> {
  const r = await pdsPost("/xrpc/com.atproto.server.requestEmailConfirmation", accessJwt);
  if (!r.ok) {
    log.warn("The PDS didn't send a confirmation email", { did, status: r.status, error: r.error });
    return {
      ok: false,
      message: r.status === 429 ? "We've sent this account a lot of codes. Please try again in an hour." : TRY_AGAIN,
    };
  }
  const db = await getDb();
  await db.update(pdsSignup).set({ confirmationSentAt: new Date() }).where(eq(pdsSignup.did, did));
  log.info("Sent a confirmation email", { did });
  return { ok: true };
}

/** Sends the first confirmation email, right after createAccount, with the session it returned. */
export async function sendFirstConfirmation(did: string, accessJwt: string): Promise<ConfirmResult> {
  return requestCode(did, accessJwt);
}

function waitMessage(seconds: number): string {
  return `Please wait ${seconds} second${seconds === 1 ? "" : "s"} before sending another code.`;
}

/**
 * Sends another confirmation email to `did`'s unconfirmed account, at most
 * one every RESEND_SECONDS (the PDS also limits it, to 5 an hour). Used by
 * /signup/confirm and by the admin page.
 */
export async function resendConfirmation(did: string): Promise<ConfirmResult> {
  const row = await signupRow(did);
  if (!row) return { ok: false, message: "That account isn't waiting for a confirmation." };
  if (row.emailConfirmedAt) return { ok: false, message: "That account's email is already confirmed." };
  const wait = resendWait(row.confirmationSentAt);
  if (wait > 0) return { ok: false, message: waitMessage(wait) };
  try {
    return await withAccountSession(did, async (accessJwt, info) => {
      if (info.emailConfirmed) {
        await markConfirmed(did);
        return { ok: false, message: "That account's email is already confirmed." };
      }
      // Again under the lock, so overlapping requests can't both send.
      const again = resendWait(info.confirmationSentAt);
      if (again > 0) return { ok: false, message: waitMessage(again) };
      return requestCode(did, accessJwt);
    });
  } catch (err) {
    if (!(err instanceof NoSessionError)) log.error("Couldn't resend a confirmation email", { did, err });
    return { ok: false, message: TRY_AGAIN };
  }
}

/** Confirms `did`'s email with the code it was sent. */
export async function confirmSignupEmail(did: string, typed: string): Promise<ConfirmResult> {
  const code = normalizeConfirmationCode(typed);
  if (!code) return { ok: false, message: "Enter the code from the email. It looks like ABCDE-12345." };
  const row = await signupRow(did);
  if (!row) return { ok: false, message: "We couldn't find that account. Please sign up again." };
  if (row.emailConfirmedAt) return { ok: true };
  try {
    return await withAccountSession(did, async (accessJwt, info) => {
      if (info.emailConfirmed) {
        await markConfirmed(did);
        return { ok: true };
      }
      if (!info.email) return { ok: false, message: TRY_AGAIN };
      const r = await pdsPost("/xrpc/com.atproto.server.confirmEmail", accessJwt, { email: info.email, token: code });
      if (r.ok) {
        await markConfirmed(did);
        return { ok: true };
      }
      if (r.error === "ExpiredToken") return { ok: false, message: "That code has expired. Codes last 15 minutes: send a new one below." };
      if (r.error === "InvalidToken") return { ok: false, message: "That code isn't right. Check the latest email we sent." };
      log.warn("The PDS didn't confirm an email", { did, status: r.status, error: r.error });
      return { ok: false, message: TRY_AGAIN };
    });
  } catch (err) {
    if (!(err instanceof NoSessionError)) log.error("Couldn't confirm an email", { did, err });
    return { ok: false, message: TRY_AGAIN };
  }
}

/** Changes `did`'s unconfirmed email address, for a typo, and sends a code to the new one. */
export async function changeSignupEmail(did: string, typed: string): Promise<ConfirmResult> {
  const email = typed.trim();
  const problem = emailError(email);
  if (problem) return { ok: false, message: problem };
  const row = await signupRow(did);
  if (!row) return { ok: false, message: "We couldn't find that account. Please sign up again." };
  if (row.emailConfirmedAt) return { ok: false, message: "This account's email is already confirmed." };
  const wait = resendWait(row.confirmationSentAt);
  if (wait > 0) return { ok: false, message: waitMessage(wait) };
  try {
    return await withAccountSession(did, async (accessJwt, info) => {
      if (info.emailConfirmed) {
        await markConfirmed(did);
        return { ok: false, message: "This account's email is already confirmed." };
      }
      const again = resendWait(info.confirmationSentAt);
      if (again > 0) return { ok: false, message: waitMessage(again) };
      // While the email is unconfirmed, the PDS changes it without a code.
      const r = await pdsPost("/xrpc/com.atproto.server.updateEmail", accessJwt, { email });
      if (!r.ok) {
        log.warn("The PDS didn't change a new account's email", { did, status: r.status, error: r.error });
        return { ok: false, message: r.status === 400 && r.message ? r.message : TRY_AGAIN };
      }
      const db = await getDb();
      await db.update(pdsSignup).set({ email: email.toLowerCase() }).where(eq(pdsSignup.did, did));
      log.info("Changed a new account's email", { did });
      return requestCode(did, accessJwt);
    });
  } catch (err) {
    if (!(err instanceof NoSessionError)) log.error("Couldn't change a new account's email", { did, err });
    return { ok: false, message: TRY_AGAIN };
  }
}

/**
 * Whether `did` is a foto-log.com sign-up whose email isn't confirmed yet,
 * which keeps it out of foto-log. Checks with the PDS first, in case the
 * email was confirmed elsewhere (such as the Bluesky app): through the
 * invite service, which doesn't need the stored session (a password reset
 * revokes it), then with the stored session. If neither can tell, the
 * account stays held. Accounts made before email confirmation existed, or
 * not through /signup, aren't held.
 */
export async function needsEmailConfirmation(did: string): Promise<boolean> {
  const row = await signupRow(did);
  if (!row || row.emailConfirmedAt) return false;
  // An account that has moved to another PDS is that PDS's to vouch for;
  // ours can no longer tell, and would hold it back for good.
  if (await movedOffFotoLogPds(did)) return false;
  let confirmed = await accountEmailConfirmed(did).catch(() => null);
  if (confirmed === true) {
    await markConfirmedLocked(did);
    return false;
  }
  if (confirmed === false) return true;
  try {
    confirmed = await withAccountSession(did, async (_jwt, info) => {
      if (info.emailConfirmed) await markConfirmed(did);
      return info.emailConfirmed;
    });
    if (confirmed) return false;
  } catch (err) {
    if (!(err instanceof NoSessionError)) log.warn("Couldn't check a new account's email", { did, err });
  }
  return true;
}

/** Whether `did` now lives on a PDS other than pds.foto-log.com. False if that can't be told. */
async function movedOffFotoLogPds(did: string): Promise<boolean> {
  const actor = await resolveActor(did, { fresh: true });
  return actor !== null && actor.pds.origin !== FOTO_LOG_PDS_URL;
}

export type UnconfirmedSignup = { did: string; handle: string; email: string | null; createdAt: Date; deadline: Date };

/** Sign-ups still waiting for email confirmation, newest first, for the admin page. */
export async function unconfirmedSignups(): Promise<UnconfirmedSignup[]> {
  const db = await getDb();
  const rows = await db
    .select({ did: pdsSignup.did, handle: pdsSignup.handle, email: pdsSignup.email, createdAt: pdsSignup.createdAt })
    .from(pdsSignup)
    .where(isNull(pdsSignup.emailConfirmedAt))
    .orderBy(desc(pdsSignup.createdAt))
    .limit(200);
  return rows.map((r) => ({ ...r, deadline: unconfirmedDeadline(r.createdAt) }));
}

/**
 * Deletes accounts whose email is still unconfirmed UNCONFIRMED_DAYS after
 * sign-up: from the PDS (through the invite service), then from pds_signup,
 * so their names are free again. Run by the index tick; a few at a time.
 */
export async function expireUnconfirmedSignups(now = new Date()): Promise<{ deleted: number; confirmed: number; failed: number }> {
  const db = await getDb();
  const cutoff = new Date(now.getTime() - UNCONFIRMED_DAYS * 86_400_000);
  const rows = await db
    .select({ did: pdsSignup.did, handle: pdsSignup.handle })
    .from(pdsSignup)
    .where(and(isNull(pdsSignup.emailConfirmedAt), lt(pdsSignup.createdAt, cutoff)))
    .limit(10);
  const result = { deleted: 0, confirmed: 0, failed: 0 };
  for (const { did, handle } of rows) {
    const outcome = await deleteUnconfirmedAccount(did);
    if (outcome === "deleted" || outcome === "gone") {
      await db.delete(pdsSignup).where(and(eq(pdsSignup.did, did), isNull(pdsSignup.emailConfirmedAt)));
      log.info("Deleted an account that never confirmed its email", { did, handle, outcome });
      result.deleted++;
    } else if (outcome === "confirmed") {
      await markConfirmedLocked(did);
      result.confirmed++;
    } else {
      result.failed++;
    }
  }
  return result;
}
