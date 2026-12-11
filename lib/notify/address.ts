/**
 * Area codes in the +1 plan (NANP) that aren't the United States: Canada,
 * and the Caribbean and Atlantic countries that share +1. US territories
 * (Puerto Rico, the US Virgin Islands, Guam, the Northern Marianas,
 * American Samoa) are kept.
 */
const NON_US_AREA_CODES = new Set([
  // Canada
  "204", "226", "236", "249", "250", "257", "263", "289", "306", "343", "354", "365", "367", "368", "382", "387",
  "403", "416", "418", "428", "431", "437", "438", "450", "460", "468", "474", "506", "514", "519", "548", "579",
  "581", "584", "587", "604", "613", "639", "647", "672", "683", "705", "709", "742", "753", "778", "780", "782",
  "807", "819", "825", "867", "873", "879", "902", "905", "942",
  // Caribbean and Atlantic countries
  "242", "246", "264", "268", "284", "345", "441", "473", "649", "658", "664", "721", "758", "767", "784", "809",
  "829", "849", "868", "869", "876",
]);

/**
 * Area codes that aren't for mobile phones in one place: toll-free (8XX),
 * premium (900), personal (5XX), and other non-geographic N00 codes.
 */
const NON_GEOGRAPHIC_AREA_CODE = /^(?:[2-9]00|8(?:33|44|55|66|77|88)|5(?:2\d|33|44|55|66|77|88))$/;

/** A US mobile number as typed, in E.164 (+1XXXXXXXXXX), or null if it can't be one. Other +1 countries aren't taken. */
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
  const area = digits.slice(0, 3);
  if (NON_US_AREA_CODES.has(area) || NON_GEOGRAPHIC_AREA_CODE.test(area)) return null;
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
