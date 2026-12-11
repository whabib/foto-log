import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/** How long a confirmation code works. */
export const CODE_TTL_MS = 10 * 60 * 1000;
/** Wrong tries allowed per code. */
export const CODE_MAX_ATTEMPTS = 5;
/** Seconds between codes to one channel, and to one address from anyone. */
export const CODE_RESEND_SECONDS = 60;
/** Codes allowed per channel per hour. */
export const CODES_PER_HOUR = 5;

/** A random 6-digit code, leading zeros kept. */
export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** The code as typed, digits only, or null if it isn't 6 digits. */
export function normalizeCode(typed: string): string | null {
  const digits = typed.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** A keyed hash of `code`, bound to the channel it was sent for. */
export function hashCode(key: Buffer | string, channelId: string, code: string): string {
  return createHmac("sha256", key).update(`notify-code:${channelId}:${code}`).digest("base64url");
}

/** Whether `code` hashes to `stored`, in constant time. */
export function codeMatches(key: Buffer | string, channelId: string, code: string, stored: string): boolean {
  const given = Buffer.from(hashCode(key, channelId, code));
  const expected = Buffer.from(stored);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** How long code sends are kept for the limits. */
export const CODE_SEND_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Seconds until another code may go, given earlier sends (any order), by one list's limits. */
function waitFor(sends: Date[], now: number): number {
  const recent = sends.map((d) => d.getTime()).filter((t) => now - t < 3_600_000).sort((a, b) => a - b);
  let wait = 0;
  const last = recent.at(-1);
  if (last !== undefined) wait = Math.max(wait, Math.ceil((last + CODE_RESEND_SECONDS * 1000 - now) / 1000));
  if (recent.length >= CODES_PER_HOUR) {
    // The hour frees up when the oldest send that still counts falls out of it.
    const oldest = recent[recent.length - CODES_PER_HOUR];
    wait = Math.max(wait, Math.ceil((oldest + 3_600_000 - now) / 1000));
  }
  return Math.max(0, wait);
}

/**
 * Seconds until another code may be sent, or 0 if one may go now. Codes go
 * at most one a minute and CODES_PER_HOUR an hour, both for the member's
 * channel (`channelSends`) and for the address, from anyone (`addressSends`).
 */
export function codeWait(sends: { channelSends: Date[]; addressSends: Date[] }, now = new Date()): number {
  const t = now.getTime();
  return Math.max(waitFor(sends.channelSends, t), waitFor(sends.addressSends, t));
}

/** "Please wait 45 seconds…" or "…12 minutes…" */
export function waitMessage(seconds: number): string {
  if (seconds > 90) {
    const minutes = Math.ceil(seconds / 60);
    return `You've asked for a lot of codes. Please wait ${minutes} minutes before sending another.`;
  }
  return `Please wait ${seconds} second${seconds === 1 ? "" : "s"} before sending another code.`;
}
