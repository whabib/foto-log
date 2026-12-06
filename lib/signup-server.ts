import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import { encrypt } from "@/lib/crypto";
import { and, count, eq, gte, lt } from "drizzle-orm";
import { isNameHeld } from "@/lib/account-delete-server";
import { secret } from "@/lib/config";
import { getDb, withLock } from "@/lib/db";
import { pdsSignup, signupAttempt, signupSettings } from "@/lib/db/schema";
import { didForName } from "@/lib/fotolog-name-server";
import { handleLabelProblem, nameForHandleLabel, normalizeName, PDS_HANDLE_SUFFIX } from "@/lib/fotolog-name";
import { log } from "@/lib/log";
import { FOTO_LOG_PDS_URL, holderOfPdsHandle } from "@/lib/pds-handles-server";
import { postToPds } from "@/lib/safe-fetch";
import {
  applySignupChange,
  ATTEMPTS_PER_HOUR,
  capFor,
  DEFAULT_SETTINGS,
  type SignupChange,
  type SignupGate,
  type SignupInputErrors,
  type SignupSettings,
  signupDay,
  signupDayStart,
  signupGate,
} from "@/lib/signup";

const SETTINGS_ID = 1;

/** The admin's sign-up switches, or the defaults (on, 20 a day). */
export async function getSignupSettings(): Promise<SignupSettings> {
  const db = await getDb();
  const [row] = await db.select().from(signupSettings).where(eq(signupSettings.id, SETTINGS_ID)).limit(1);
  return row
    ? { enabled: row.enabled, limited: row.limited, dailyCap: row.dailyCap, extraDay: row.extraDay, extra: row.extra }
    : DEFAULT_SETTINGS;
}

export type SignupStatus = {
  settings: SignupSettings;
  day: string;
  count: number;
  cap: number | null;
  gate: SignupGate;
  updatedBy: string | null;
  updatedAt: Date | null;
};

/** Today's sign-ups against the cap, and whether sign-up is open. */
export async function signupStatus(now = new Date()): Promise<SignupStatus> {
  const db = await getDb();
  const [settings, [{ n }], [row]] = await Promise.all([
    getSignupSettings(),
    db.select({ n: count() }).from(pdsSignup).where(gte(pdsSignup.createdAt, signupDayStart(now))),
    db
      .select({ updatedBy: signupSettings.updatedBy, updatedAt: signupSettings.updatedAt })
      .from(signupSettings)
      .where(eq(signupSettings.id, SETTINGS_ID))
      .limit(1),
  ]);
  const day = signupDay(now);
  return {
    settings,
    day,
    count: n,
    cap: capFor(settings, day),
    gate: signupGate(settings, day, n),
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** An admin's change to the sign-up switches, recorded with who and when. */
export async function changeSignupSettings(adminDid: string, change: SignupChange): Promise<void> {
  await withLock("pds-signup", async () => {
    const next = applySignupChange(await getSignupSettings(), change, signupDay(new Date()));
    const db = await getDb();
    const values = { ...next, updatedBy: adminDid, updatedAt: new Date() };
    await db
      .insert(signupSettings)
      .values({ id: SETTINGS_ID, ...values })
      .onConflictDoUpdate({ target: signupSettings.id, set: values });
    log.info("Sign-up settings changed", { by: adminDid, change, settings: next });
  });
}

/** A keyed hash of the client's IP address, so the rate limit stores no addresses. */
export function clientKey(ip: string): string {
  return createHmac("sha256", secret("COOKIE_SECRET", "dev-cookie-secret-do-not-use-in-prod"))
    .update(`signup:${ip}`)
    .digest("base64url");
}

/** Counts a sign-up attempt by `client`; false if it has made ATTEMPTS_PER_HOUR in the last hour. */
export async function allowSignupAttempt(client: string, now = new Date()): Promise<boolean> {
  const db = await getDb();
  await db.delete(signupAttempt).where(lt(signupAttempt.at, new Date(now.getTime() - 86_400_000)));
  const [{ n }] = await db
    .select({ n: count() })
    .from(signupAttempt)
    .where(and(eq(signupAttempt.client, client), gte(signupAttempt.at, new Date(now.getTime() - 3_600_000))));
  if (n >= ATTEMPTS_PER_HOUR) return false;
  await db.insert(signupAttempt).values({ client, at: now });
  return true;
}

export type HandleCheck = { ok: true; label: string; handle: string; name: string | null } | { ok: false; message: string };

/**
 * Whether `input` (a label, or label.foto-log.com) is free for a new
 * account: a valid handle label, not reserved, not an existing handle on
 * the PDS (or a member's recorded one), and not another member's Fotolog
 * name or one held for a member who left. The PDS applies its own rules
 * (its reserved list, slur filter) when the account is created.
 */
export async function checkSignupHandle(input: string): Promise<HandleCheck> {
  const typed = normalizeName(input.slice(0, 100));
  const label = typed.endsWith(PDS_HANDLE_SUFFIX) ? typed.slice(0, -PDS_HANDLE_SUFFIX.length) : typed;
  const problem = handleLabelProblem(label);
  if (problem) return { ok: false, message: problem };
  const name = nameForHandleLabel(label);
  if (name && ((await didForName(name)) || (await isNameHeld(name)))) return { ok: false, message: "That name is taken." };
  let holder: string | null;
  try {
    holder = await holderOfPdsHandle(label);
  } catch {
    return { ok: false, message: "We couldn't check that name just now. Please try again." };
  }
  if (holder) return { ok: false, message: "That name is taken." };
  return { ok: true, label, handle: `${label}${PDS_HANDLE_SUFFIX}`, name };
}

/**
 * The invite service on the PDS server, which mints single-use invite codes
 * and deletes unconfirmed accounts (docs/pds.md). It's only reachable inside
 * the VPC: Cloud Run reaches the VM's internal address through Direct VPC
 * egress. PDS_INVITE_URL overrides the invite path; the delete path is on the
 * same host.
 */
const INVITE_SERVICE_URL = "http://10.128.0.2:3001/_foto-log/invite";
const DELETE_PATH = "/_foto-log/delete-unconfirmed";
const STATUS_PATH = "/_foto-log/account-status";

function inviteKey(): string | null {
  return process.env.PDS_INVITE_KEY?.trim() || null;
}

/** Whether this server can create accounts (it has the invite service's key). */
export function canCreateAccounts(): boolean {
  return inviteKey() !== null;
}

type PdsError = { error?: unknown; message?: unknown };

async function pdsCall(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: PdsError }> {
  const res = await postToPds(new URL(path, FOTO_LOG_PDS_URL), body, headers);
  const data = (await res.json().catch(() => ({}))) as unknown;
  return res.ok ? { ok: true, data } : { ok: false, status: res.status, error: (data ?? {}) as PdsError };
}

/**
 * POSTs `fields` to the invite service at `path`. The request is signed with
 * PDS_INVITE_KEY (HMAC-SHA256 over "<timestamp>.<body>") and carries a fresh
 * nonce, so it can't be replayed.
 */
async function callInviteService(
  key: string,
  path: string | null,
  fields: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const body = JSON.stringify({ nonce: randomBytes(16).toString("hex"), ...fields });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");
  const inviteUrl = process.env.PDS_INVITE_URL || INVITE_SERVICE_URL;
  // A plain fetch: postToPds's SSRF guard refuses private addresses, and
  // this one is fixed configuration, not user input.
  let res: Response;
  try {
    res = await fetch(path ? new URL(path, inviteUrl).toString() : inviteUrl, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-foto-log-timestamp": timestamp, "x-foto-log-signature": signature },
      body,
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return { ok: false, status: 0, data: { error: String(err) } };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data: data && typeof data === "object" ? data : {} };
}

/** Asks the invite service for one single-use code. */
async function mintInviteCode(key: string): Promise<{ ok: true; code: string } | { ok: false; status: number; error: unknown }> {
  const r = await callInviteService(key, null);
  if (r.ok && typeof r.data.code === "string") return { ok: true, code: r.data.code };
  return { ok: false, status: r.status, error: r.data.error ?? null };
}

export type DeleteUnconfirmedResult = "deleted" | "gone" | "confirmed" | "too-new" | "failed";

/**
 * Asks the invite service to delete `did`'s account on the PDS. The service
 * only deletes an account whose email is still unconfirmed a week after it
 * was made, checking with the PDS itself, so the key can't delete anyone else.
 */
export async function deleteUnconfirmedAccount(did: string): Promise<DeleteUnconfirmedResult> {
  const key = inviteKey();
  if (!key) return "failed";
  const r = await callInviteService(key, DELETE_PATH, { did });
  if (r.ok) return "deleted";
  // Only the service's own answer counts: a plain NotFound may be an older service without this path.
  if (r.data.error === "AccountNotFound") return "gone";
  if (r.data.error === "Confirmed") return "confirmed";
  if (r.data.error === "TooNew") return "too-new";
  log.error("The invite service didn't delete an unconfirmed account", { did, status: r.status, error: r.data.error ?? null });
  return "failed";
}

/**
 * Whether the PDS says `did`'s email is confirmed, asked through the invite
 * service (so it doesn't depend on the account's stored session), or null
 * if that can't be told.
 */
export async function accountEmailConfirmed(did: string): Promise<boolean | null> {
  const key = inviteKey();
  if (!key) return null;
  const r = await callInviteService(key, STATUS_PATH, { did });
  if (r.ok && typeof r.data.emailConfirmed === "boolean") return r.data.emailConfirmed;
  log.warn("The invite service didn't report an account's status", { did, status: r.status, error: r.data.error ?? null });
  return null;
}

export type CreateAccountResult =
  | { ok: true; handle: string; did: string; accessJwt: string }
  | { ok: false; reason: "closed" | "full" | "unavailable" | "failed"; message: string }
  | { ok: false; reason: "invalid"; errors: SignupInputErrors };

/**
 * Creates `label`.foto-log.com on the PDS, if sign-up is open and today's
 * cap isn't reached. One sign-up at a time (an advisory lock), so the cap
 * can't be overshot. The PDS still requires invites, so nobody can skip
 * the cap by signing up there directly: this gets a single-use code from
 * the invite service on the PDS server and uses it at once. A failed createAccount doesn't count against the day,
 * and its code is just never used. Never logs the password or the code.
 *
 * The account starts unconfirmed: its email address is kept, along with its
 * PDS refresh token (encrypted), until the email is confirmed
 * (lib/signup-confirm-server.ts). The access token is returned so the first
 * confirmation email can go out at once.
 */
export async function createPdsAccount(input: { label: string; email: string; password: string }): Promise<CreateAccountResult> {
  const key = inviteKey();
  if (!key) return { ok: false, reason: "unavailable", message: "Sign-up isn't available right now. Please try again later." };
  return withLock("pds-signup", async () => {
    const status = await signupStatus();
    if (!status.gate.open) {
      return status.gate.reason === "closed"
        ? { ok: false, reason: "closed", message: "Sign-up is closed right now." }
        : { ok: false, reason: "full", message: "Today's sign-ups are full. Please try again tomorrow." };
    }
    const handle = await checkSignupHandle(input.label);
    if (!handle.ok) return { ok: false, reason: "invalid", errors: { handle: handle.message } };

    const invite = await mintInviteCode(key);
    if (!invite.ok) {
      log.error("Couldn't mint an invite code for sign-up", { status: invite.status, error: invite.error });
      return { ok: false, reason: "failed", message: "Something went wrong creating your account. Please try again." };
    }

    const created = await pdsCall("/xrpc/com.atproto.server.createAccount", {
      handle: handle.handle,
      email: input.email,
      password: input.password,
      inviteCode: invite.code,
    });
    if (!created.ok) {
      const { error, message } = created.error;
      const text = typeof message === "string" ? message : "";
      log.warn("PDS refused a sign-up", { handle: handle.handle, status: created.status, error, message: text });
      if (error === "HandleNotAvailable" || error === "InvalidHandle" || error === "UnsupportedDomain") {
        return { ok: false, reason: "invalid", errors: { handle: text ? `${text}.` : "That name isn't available." } };
      }
      if (/email/i.test(text)) return { ok: false, reason: "invalid", errors: { email: text } };
      if (/password/i.test(text)) return { ok: false, reason: "invalid", errors: { password: text } };
      return { ok: false, reason: "failed", message: "Something went wrong creating your account. Please try again." };
    }
    const { did, accessJwt, refreshJwt } = created.data as { did?: unknown; accessJwt?: unknown; refreshJwt?: unknown };
    if (typeof did !== "string" || typeof accessJwt !== "string" || typeof refreshJwt !== "string") {
      log.error("createAccount returned no DID", { handle: handle.handle });
      return { ok: false, reason: "failed", message: "Something went wrong creating your account. Please try again." };
    }
    const db = await getDb();
    await db
      .insert(pdsSignup)
      .values({ did, handle: handle.handle, email: input.email, session: encrypt(refreshJwt, `pds-signup:${did}`) })
      .onConflictDoNothing();
    log.info("New account on pds.foto-log.com", { did, handle: handle.handle });
    // The session is only for confirming the email: sign-in goes through OAuth.
    return { ok: true, handle: handle.handle, did, accessJwt };
  });
}
