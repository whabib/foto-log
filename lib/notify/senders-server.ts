import "server-only";
import { log } from "@/lib/log";
import { maskEmail } from "./address";
import { isProduction, notifyConfig } from "./config-server";
import type { EmailMessage } from "./messages";

/*
 * Resend (email) and Twilio (texts), over plain fetch to keep the image
 * small. Without a provider's keys, messages are logged instead of sent.
 */

export type SendResult =
  | { ok: true; providerId: string | null }
  /** `retryable`: worth trying again later (rate limit, outage). `optedOut`: Twilio says the number replied STOP. */
  | { ok: false; retryable: boolean; error: string; optedOut?: boolean };

const TIMEOUT_MS = 10_000;

function failure(status: number, error: string): SendResult {
  return { ok: false, retryable: status === 429 || status >= 500, error };
}

export async function sendEmail(
  to: string,
  message: EmailMessage,
  opts: { unsubscribeUrl?: string; idempotencyKey?: string } = {},
): Promise<SendResult> {
  const apiKey = notifyConfig.resendApiKey;
  if (!apiKey) {
    (isProduction ? log.warn : log.info)("Notification email not sent: no RESEND_API_KEY", {
      to: maskEmail(to),
      subject: message.subject,
      ...(isProduction ? {} : { text: message.text }),
    });
    return { ok: true, providerId: null };
  }
  const headers: Record<string, string> = {};
  if (opts.unsubscribeUrl) {
    // RFC 8058 one-click unsubscribe, which Gmail and Yahoo ask bulk senders for.
    headers["List-Unsubscribe"] = `<${opts.unsubscribeUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey.slice(0, 256) } : {}),
      },
      body: JSON.stringify({
        from: notifyConfig.emailFrom,
        to: [to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(Object.keys(headers).length ? { headers } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: unknown; name?: unknown; message?: unknown };
    if (!res.ok) {
      return failure(res.status, `Resend ${res.status}: ${String(data.name ?? "")} ${String(data.message ?? "")}`.trim());
    }
    return { ok: true, providerId: typeof data.id === "string" ? data.id : null };
  } catch (err) {
    return { ok: false, retryable: true, error: `Resend request failed: ${(err as Error).message}` };
  }
}

/** Twilio error codes for a number that can't get texts, now or ever. */
const TWILIO_OPTED_OUT = 21610;

export async function sendSms(to: string, body: string): Promise<SendResult> {
  const twilio = notifyConfig.twilio;
  if (!twilio) {
    (isProduction ? log.warn : log.info)("Notification text not sent: no Twilio settings", {
      to: `${to.slice(0, -4).replace(/\d/g, "*")}${to.slice(-4)}`,
      ...(isProduction ? {} : { body }),
    });
    return { ok: true, providerId: null };
  }
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ To: to, MessagingServiceSid: twilio.messagingServiceSid, Body: body }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as { sid?: unknown; code?: unknown; message?: unknown };
    if (!res.ok) {
      const result = failure(res.status, `Twilio ${res.status}: ${String(data.code ?? "")} ${String(data.message ?? "")}`.trim());
      if (data.code === TWILIO_OPTED_OUT && !result.ok) result.optedOut = true;
      return result;
    }
    return { ok: true, providerId: typeof data.sid === "string" ? data.sid : null };
  } catch (err) {
    return { ok: false, retryable: true, error: `Twilio request failed: ${(err as Error).message}` };
  }
}
