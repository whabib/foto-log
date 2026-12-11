/** A US mobile number as typed, in E.164 (+1XXXXXXXXXX), or null if it can't be one. */
export function normalizeUsPhone(typed: string): string | null {
  const trimmed = typed.trim();
  // Only digits and the usual punctuation; letters (vanity numbers) aren't taken.
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  let digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) {
    if (!digits.startsWith("1")) return null;
    digits = digits.slice(1);
  } else if (digits.length === 11 && digits.startsWith("1")) {
    digits = digits.slice(1);
  }
  if (digits.length !== 10) return null;
  // NANP: area code and exchange can't start with 0 or 1, and N11 area codes aren't numbers.
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return null;
  if (digits[1] === "1" && digits[2] === "1") return null;
  return `+1${digits}`;
}

/** +12125551234 as (212) 555-1234, for showing back to the member. */
export function formatUsPhone(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** The longest email address accepted (RFC 5321's path limit). */
const MAX_EMAIL = 254;

/** An email address as typed, trimmed and with the domain lowercased, or null if it doesn't look like one. */
export function normalizeEmail(typed: string): string | null {
  const email = typed.trim();
  if (email.length > MAX_EMAIL) return null;
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  if (local.length > 64 || /[\s<>(),;:"\\[\]]/.test(local)) return null;
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return null;
  return `${local}@${domain}`;
}

/** user@example.com as u***@example.com, for log lines and notices. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 1 ? "***" : `${email[0]}***${email.slice(at)}`;
}
