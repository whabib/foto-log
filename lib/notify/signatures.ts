import { createHmac, timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Twilio's request signature: base64 HMAC-SHA1, keyed with the auth token,
 * of the full public URL followed by each POST parameter's name and value,
 * sorted by name. https://www.twilio.com/docs/usage/security#validating-requests
 */
export function twilioSignature(authToken: string, url: string, params: Iterable<[string, string]>): string {
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const data = url + sorted.map(([k, v]) => k + v).join("");
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/** Whether `given` (the X-Twilio-Signature header) signs this request. */
export function validTwilioSignature(
  authToken: string,
  url: string,
  params: Iterable<[string, string]>,
  given: string | null,
): boolean {
  return given !== null && safeEqual(twilioSignature(authToken, url, params), given);
}

/** How far a webhook's timestamp may be from now, either way. */
const WEBHOOK_TOLERANCE_S = 5 * 60;

/**
 * Checks a Resend webhook, which is signed the Svix way: the svix-signature
 * header lists `v1,<base64 HMAC-SHA256>` signatures of `id.timestamp.body`,
 * keyed with the secret after its `whsec_` prefix, base64-decoded.
 */
export function validSvixSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  now = Date.now(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return signature
    .split(" ")
    .map((s) => s.split(",", 2))
    .some(([version, sig]) => version === "v1" && sig !== undefined && safeEqual(sig, expected));
}

/** What an inbound text asks for, by Twilio's standard opt-out and opt-in keywords. */
export function smsKeyword(body: string): "stop" | "start" | "help" | null {
  const word = body.trim().toUpperCase();
  if (["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "STOP ALL"].includes(word)) {
    return "stop";
  }
  if (["START", "UNSTOP", "YES"].includes(word)) return "start";
  if (["HELP", "INFO"].includes(word)) return "help";
  return null;
}
