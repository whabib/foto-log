import "server-only";
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { decrypt, encrypt, keyedHash } from "@/lib/crypto";
import { getDb, withLock } from "@/lib/db";
import { notificationChannel, notificationPref } from "@/lib/db/schema";
import { log } from "@/lib/log";
import { formatUsPhone, maskEmail, normalizeEmail, normalizeUsPhone } from "./address";
import {
  CODE_MAX_ATTEMPTS,
  CODE_RESEND_SECONDS,
  CODE_TTL_MS,
  codeMatches,
  codeWait,
  hashCode,
  newCode,
  nextWindow,
  normalizeCode,
  waitMessage,
} from "./codes";
import { type Channel, CHANNELS, type EventType, EVENT_TYPES, isChannel, isEventType } from "./kinds";
import { codeEmail, codeSms } from "./messages";
import { sendEmail, sendSms } from "./senders-server";
import type { UnsubscribeTarget } from "./unsubscribe";

/*
 * A member's notification channels (one email, one US mobile number) and
 * which notifications they turned on. A channel is used only after the
 * member enters the 6-digit code sent to it.
 */

const addressContext = (did: string, kind: Channel) => `notification_channel:${did}:${kind}`;

/** The keyed hash a channel's address is looked up by (webhooks, per-address limits). */
export function addressHash(kind: Channel, address: string): string {
  return keyedHash(`notify-address:${kind}`, address);
}

/** Codes are bound to the member, channel and address they were sent for. */
function codeKey(): string {
  return keyedHash("notify-code-key", "v1");
}
const codeChannelId = (did: string, kind: Channel, address: string) => `${did}:${kind}:${address}`;

const lockName = (did: string, kind: Channel) => `notify-channel:${did}:${kind}`;

/** One channel as the settings page shows it. */
export type ChannelView = {
  kind: Channel;
  /** The address as stored, formatted for display: an email address, or a phone number as (212) 555-1234. */
  address: string;
  verified: boolean;
  /** A code was sent and can still be entered. */
  codePending: boolean;
  optedOut: boolean;
  disabledReason: string | null;
};

export type NotificationSettings = {
  channels: Partial<Record<Channel, ChannelView>>;
  /** "event:channel" for each notification turned on. */
  prefs: string[];
};

export const prefKey = (event: EventType, channel: Channel) => `${event}:${channel}`;

/** The member's channels and preferences, for the settings page. */
export async function getNotificationSettings(did: string): Promise<NotificationSettings> {
  const db = await getDb();
  const [rows, prefs] = await Promise.all([
    db.select().from(notificationChannel).where(eq(notificationChannel.did, did)),
    db.select().from(notificationPref).where(eq(notificationPref.did, did)),
  ]);
  const now = Date.now();
  const channels: NotificationSettings["channels"] = {};
  for (const r of rows) {
    if (!isChannel(r.kind)) continue;
    let address: string;
    try {
      address = decrypt(r.addressEnc, addressContext(did, r.kind));
    } catch (err) {
      log.error("Couldn't decrypt a notification address", { did, kind: r.kind, err });
      continue;
    }
    channels[r.kind] = {
      kind: r.kind,
      address: r.kind === "sms" ? formatUsPhone(address) : address,
      verified: r.verifiedAt !== null,
      codePending: r.codeHash !== null && r.codeExpiresAt !== null && r.codeExpiresAt.getTime() > now,
      optedOut: r.optedOutAt !== null,
      disabledReason: r.disabledReason,
    };
  }
  return {
    channels,
    prefs: prefs.flatMap((p) => (isEventType(p.event) && isChannel(p.channel) ? [prefKey(p.event, p.channel)] : [])),
  };
}

export type ChannelResult = { ok: true; message?: string } | { ok: false; message: string };

const TRY_AGAIN = "Something went wrong. Please try again in a minute.";

/** The address as stored, from what was typed, or an error to show. */
function parseAddress(kind: Channel, typed: string): { address: string } | { error: string } {
  if (kind === "email") {
    const address = normalizeEmail(typed);
    return address ? { address } : { error: "Enter an email address, like you@example.com." };
  }
  const address = normalizeUsPhone(typed);
  return address ? { address } : { error: "Enter a US mobile number, like (212) 555-1234." };
}

/**
 * Sends a 6-digit code to `typed` (an email address or US mobile number)
 * and remembers it for `did`. A new address replaces the old one and needs
 * confirming again. Limited to one code a minute per channel and per
 * address, and CODES_PER_HOUR an hour per channel.
 */
export async function sendChannelCode(did: string, kind: Channel, typed: string): Promise<ChannelResult> {
  const parsed = parseAddress(kind, typed);
  if ("error" in parsed) return { ok: false, message: parsed.error };
  const { address } = parsed;
  const hash = addressHash(kind, address);
  const db = await getDb();

  // Someone else sent a code to this address a moment ago: don't let several accounts flood one inbox or phone.
  const [recent] = await db
    .select({ did: notificationChannel.did })
    .from(notificationChannel)
    .where(
      and(
        eq(notificationChannel.addressHash, hash),
        ne(notificationChannel.did, did),
        gt(notificationChannel.codeSentAt, sql`now() - make_interval(secs => ${CODE_RESEND_SECONDS})`),
      ),
    )
    .limit(1);
  if (recent) return { ok: false, message: waitMessage(CODE_RESEND_SECONDS) };

  return withLock(lockName(did, kind), async () => {
    const [row] = await db
      .select()
      .from(notificationChannel)
      .where(and(eq(notificationChannel.did, did), eq(notificationChannel.kind, kind)))
      .limit(1);
    const sameAddress = row?.addressHash === hash;
    if (sameAddress && row.verifiedAt && !row.disabledReason && !row.optedOutAt) {
      return { ok: false, message: kind === "email" ? "That address is already confirmed." : "That number is already confirmed." };
    }
    if (sameAddress && row.optedOutAt) {
      return { ok: false, message: "This number replied STOP. Text START to Foto-log's number to turn texts back on." };
    }
    const window = { sentAt: row?.codeSentAt ?? null, windowStart: row?.codeWindowStart ?? null, inWindow: row?.codesInWindow ?? 0 };
    const now = new Date();
    const wait = codeWait(window, now);
    if (wait > 0) return { ok: false, message: waitMessage(wait) };

    const code = newCode();
    const sent =
      kind === "email"
        ? await sendEmail(address, codeEmail(code))
        : await sendSms(address, codeSms(code));
    if (!sent.ok) {
      log.warn("Couldn't send a notification code", {
        did,
        kind,
        to: kind === "email" ? maskEmail(address) : undefined,
        error: sent.error,
      });
      if (sent.optedOut) return { ok: false, message: "This number replied STOP. Text START to Foto-log's number to turn texts back on." };
      return { ok: false, message: kind === "sms" && !sent.retryable ? "We couldn't text that number. Check it and try again." : TRY_AGAIN };
    }
    const next = nextWindow(window, now);
    const values = {
      addressEnc: encrypt(address, addressContext(did, kind)),
      addressHash: hash,
      codeHash: hashCode(codeKey(), codeChannelId(did, kind, address), code),
      codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS),
      codeAttempts: 0,
      codeSentAt: now,
      codesInWindow: next.inWindow,
      codeWindowStart: next.windowStart,
      updatedAt: now,
      // A new address starts unconfirmed.
      ...(sameAddress ? {} : { verifiedAt: null, optedOutAt: null, disabledReason: null }),
    };
    await db
      .insert(notificationChannel)
      .values({ did, kind, ...values })
      .onConflictDoUpdate({ target: [notificationChannel.did, notificationChannel.kind], set: values });
    log.info("Sent a notification code", { did, kind });
    return { ok: true };
  });
}

/** Confirms `did`'s `kind` channel with the code it was sent. */
export async function confirmChannelCode(did: string, kind: Channel, typed: string): Promise<ChannelResult> {
  const code = normalizeCode(typed);
  if (!code) return { ok: false, message: "Enter the 6-digit code we sent." };
  const db = await getDb();
  return withLock(lockName(did, kind), async () => {
    const [row] = await db
      .select()
      .from(notificationChannel)
      .where(and(eq(notificationChannel.did, did), eq(notificationChannel.kind, kind)))
      .limit(1);
    if (!row) return { ok: false, message: "Send a code first." };
    if (!row.codeHash || !row.codeExpiresAt || row.codeExpiresAt.getTime() <= Date.now()) {
      return { ok: false, message: "That code has expired. Send a new one." };
    }
    if (row.codeAttempts >= CODE_MAX_ATTEMPTS) {
      return { ok: false, message: "Too many wrong codes. Send a new one." };
    }
    const where = and(eq(notificationChannel.did, did), eq(notificationChannel.kind, kind));
    const address = decrypt(row.addressEnc, addressContext(did, kind));
    if (!codeMatches(codeKey(), codeChannelId(did, kind, address), code, row.codeHash)) {
      const attempts = row.codeAttempts + 1;
      await db.update(notificationChannel).set({ codeAttempts: attempts }).where(where);
      const left = CODE_MAX_ATTEMPTS - attempts;
      return {
        ok: false,
        message: left > 0 ? `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Send a new one.",
      };
    }
    await db
      .update(notificationChannel)
      .set({
        verifiedAt: new Date(),
        codeHash: null,
        codeExpiresAt: null,
        codeAttempts: 0,
        optedOutAt: null,
        disabledReason: null,
        updatedAt: new Date(),
      })
      .where(where);
    log.info("Confirmed a notification channel", { did, kind });
    return { ok: true };
  });
}

/** Removes `did`'s `kind` channel and the notifications turned on for it. */
export async function removeChannel(did: string, kind: Channel): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.delete(notificationChannel).where(and(eq(notificationChannel.did, did), eq(notificationChannel.kind, kind)));
    await tx.delete(notificationPref).where(and(eq(notificationPref.did, did), eq(notificationPref.channel, kind)));
  });
  log.info("Removed a notification channel", { did, kind });
}

/**
 * Sets which notifications `did` gets, from "event:channel" keys. Only
 * channels that are confirmed can be turned on; the rest are left off.
 */
export async function setPreferences(did: string, wanted: string[]): Promise<void> {
  const db = await getDb();
  const verified = new Set(
    (
      await db
        .select({ kind: notificationChannel.kind, verifiedAt: notificationChannel.verifiedAt })
        .from(notificationChannel)
        .where(eq(notificationChannel.did, did))
    ).flatMap((r) => (r.verifiedAt && isChannel(r.kind) ? [r.kind] : [])),
  );
  const rows = EVENT_TYPES.flatMap((event) =>
    CHANNELS.filter((channel) => verified.has(channel) && wanted.includes(prefKey(event, channel))).map((channel) => ({
      did,
      event,
      channel,
    })),
  );
  await db.transaction(async (tx) => {
    await tx.delete(notificationPref).where(eq(notificationPref.did, did));
    if (rows.length) await tx.insert(notificationPref).values(rows);
  });
}

/** Turns off what an unsubscribe link names. */
export async function unsubscribe(target: UnsubscribeTarget): Promise<void> {
  const db = await getDb();
  await db
    .delete(notificationPref)
    .where(
      and(
        eq(notificationPref.did, target.did),
        eq(notificationPref.event, target.event),
        eq(notificationPref.channel, target.channel),
      ),
    );
  log.info("Unsubscribed from a notification", target);
}

/** Records a STOP (or, with `optedOut` false, a START) from a mobile number. Returns how many channels it changed. */
export async function setSmsOptOut(typedNumber: string, optedOut: boolean): Promise<number> {
  const number = normalizeUsPhone(typedNumber);
  if (!number) return 0;
  const db = await getDb();
  const changed = await db
    .update(notificationChannel)
    .set({ optedOutAt: optedOut ? new Date() : null, updatedAt: new Date() })
    .where(and(eq(notificationChannel.kind, "sms"), eq(notificationChannel.addressHash, addressHash("sms", number))))
    .returning({ did: notificationChannel.did });
  return changed.length;
}

/** Stops email to an address that bounced or complained. Returns how many channels it changed. */
export async function disableEmail(typedAddress: string, reason: "bounce" | "complaint"): Promise<number> {
  const address = normalizeEmail(typedAddress);
  if (!address) return 0;
  const db = await getDb();
  const changed = await db
    .update(notificationChannel)
    .set({ disabledReason: reason, updatedAt: new Date() })
    .where(and(eq(notificationChannel.kind, "email"), eq(notificationChannel.addressHash, addressHash("email", address))))
    .returning({ did: notificationChannel.did });
  return changed.length;
}

/** The decrypted channels of `dids`, for the consumer. Rows that can't be decrypted are skipped. */
export async function channelsOf(dids: string[]) {
  if (dids.length === 0) return [];
  const db = await getDb();
  const rows = await db.select().from(notificationChannel).where(inArray(notificationChannel.did, dids));
  return rows.flatMap((r) => {
    if (!isChannel(r.kind)) return [];
    try {
      return [
        {
          did: r.did,
          kind: r.kind,
          address: decrypt(r.addressEnc, addressContext(r.did, r.kind)),
          verified: r.verifiedAt !== null,
          optedOut: r.optedOutAt !== null,
          disabled: r.disabledReason !== null,
        },
      ];
    } catch (err) {
      log.error("Couldn't decrypt a notification address", { did: r.did, kind: r.kind, err });
      return [];
    }
  });
}

/** Marks `did`'s texts as opted out, when Twilio refuses to send because the number replied STOP. */
export async function markSmsOptedOut(did: string): Promise<void> {
  const db = await getDb();
  await db
    .update(notificationChannel)
    .set({ optedOutAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notificationChannel.did, did), eq(notificationChannel.kind, "sms")));
}
