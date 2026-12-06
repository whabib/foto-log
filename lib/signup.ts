/**
 * Rules for signing up on foto-log's own PDS (pds.foto-log.com) through
 * foto-log.com/signup, free of server-only imports so they can be tested.
 */

/** The day for the daily cap runs midnight to midnight in this zone. */
export const SIGNUP_TIME_ZONE = "America/New_York";
export const DEFAULT_DAILY_CAP = 20;
/** What "Allow more today" adds. */
export const EXTRA_STEP = 20;
/** Sign-up attempts allowed per client (IP) per hour. */
export const ATTEMPTS_PER_HOUR = 3;
export const PASSWORD_MIN = 8;
/** The PDS's own limit. */
export const PASSWORD_MAX = 256;

export type SignupSettings = {
  enabled: boolean;
  limited: boolean;
  dailyCap: number;
  extraDay: string | null;
  extra: number;
};

export const DEFAULT_SETTINGS: SignupSettings = {
  enabled: true,
  limited: true,
  dailyCap: DEFAULT_DAILY_CAP,
  extraDay: null,
  extra: 0,
};

function zonedParts(at: Date): { y: number; m: number; d: number; offsetMin: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: SIGNUP_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return { y: +parts.year, m: +parts.month, d: +parts.day, offsetMin: Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000) };
}

/** The sign-up day `at` falls in, "YYYY-MM-DD" in New York time. */
export function signupDay(at: Date): string {
  const { y, m, d } = zonedParts(at);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** When the sign-up day containing `at` began (midnight in New York), as an instant. */
export function signupDayStart(at: Date): Date {
  const { y, m, d } = zonedParts(at);
  // Midnight's offset can differ from now's on a DST change day; check it.
  let guess = new Date(Date.UTC(y, m - 1, d) - zonedParts(at).offsetMin * 60000);
  const { offsetMin } = zonedParts(guess);
  guess = new Date(Date.UTC(y, m - 1, d) - offsetMin * 60000);
  return guess;
}

/** Today's cap, or null when there's no limit. */
export function capFor(settings: SignupSettings, day: string): number | null {
  if (!settings.limited) return null;
  return settings.dailyCap + (settings.extraDay === day ? settings.extra : 0);
}

export type SignupGate = { open: true } | { open: false; reason: "closed" | "full" };

/** Whether one more sign-up fits today, given `count` so far. */
export function signupGate(settings: SignupSettings, day: string, count: number): SignupGate {
  if (!settings.enabled) return { open: false, reason: "closed" };
  const cap = capFor(settings, day);
  if (cap !== null && count >= cap) return { open: false, reason: "full" };
  return { open: true };
}

export type SignupInputErrors = Partial<Record<"handle" | "email" | "password" | "confirm", string>>;

/** Checks the email and passwords from the sign-up form (the handle is checked separately). */
export function signupInputErrors(email: string, password: string, confirm: string): SignupInputErrors {
  const errors: SignupInputErrors = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) errors.email = "Enter a valid email address.";
  if (password.length < PASSWORD_MIN) errors.password = `Use at least ${PASSWORD_MIN} characters.`;
  else if (password.length > PASSWORD_MAX) errors.password = `Use at most ${PASSWORD_MAX} characters.`;
  if (confirm !== password) errors.confirm = "The passwords don't match.";
  return errors;
}

export type SignupChange = "add-extra" | "unlimit" | "limit" | "disable" | "enable";

/** The settings after an admin's `change` on `day`. */
export function applySignupChange(settings: SignupSettings, change: SignupChange, day: string): SignupSettings {
  switch (change) {
    case "add-extra":
      return { ...settings, extraDay: day, extra: (settings.extraDay === day ? settings.extra : 0) + EXTRA_STEP };
    case "unlimit":
      return { ...settings, limited: false };
    case "limit":
      return { ...settings, limited: true };
    case "disable":
      return { ...settings, enabled: false };
    case "enable":
      return { ...settings, enabled: true };
  }
}

/** Days a new account has to confirm its email before it's deleted and its name freed. */
export const UNCONFIRMED_DAYS = 7;
/** Seconds between confirmation emails to one account. */
export const RESEND_SECONDS = 60;

/** When an account made at `createdAt` is deleted if its email is still unconfirmed. */
export function unconfirmedDeadline(createdAt: Date): Date {
  return new Date(createdAt.getTime() + UNCONFIRMED_DAYS * 86_400_000);
}

/** Seconds until another confirmation email may go out, or 0 if one may go now. */
export function resendWait(lastSent: Date | null, now = new Date()): number {
  if (!lastSent) return 0;
  return Math.max(0, Math.ceil((lastSent.getTime() + RESEND_SECONDS * 1000 - now.getTime()) / 1000));
}

/**
 * The confirmation code as the PDS expects it, from what was typed: the PDS
 * sends codes like "ABCDE-FGHIJ", so case, spaces and a missing hyphen are
 * forgiven. Null if it can't be one.
 */
export function normalizeConfirmationCode(typed: string): string | null {
  const plain = typed.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[A-Z0-9]{10}$/.test(plain)) return null;
  return `${plain.slice(0, 5)}-${plain.slice(5)}`;
}

/** The email check from the sign-up form, for changing the address while unconfirmed. */
export function emailError(email: string): string | null {
  return signupInputErrors(email, "x".repeat(PASSWORD_MIN), "x".repeat(PASSWORD_MIN)).email ?? null;
}
