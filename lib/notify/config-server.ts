import "server-only";
import { createHash } from "node:crypto";
import { baseUrl, isProduction, secret } from "@/lib/config";

/*
 * Notification settings from the environment (docs/infra.md). Provider keys
 * are optional: without them messages are logged instead of sent, so local
 * dev needs nothing.
 */

export const notifyConfig = {
  /** Pub/Sub topic events are published to; unset means handle them in-process (local dev). */
  get topic(): string | undefined {
    return process.env.NOTIFY_TOPIC || undefined;
  },
  get resendApiKey(): string | undefined {
    return process.env.RESEND_API_KEY || undefined;
  },
  get resendWebhookSecret(): string | undefined {
    return process.env.RESEND_WEBHOOK_SECRET || undefined;
  },
  get emailFrom(): string {
    return process.env.NOTIFY_EMAIL_FROM || "Foto-log <notifications@foto-log.com>";
  },
  get twilio(): { accountSid: string; authToken: string; messagingServiceSid: string } | undefined {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
    return accountSid && authToken && messagingServiceSid ? { accountSid, authToken, messagingServiceSid } : undefined;
  },
  /** For checking inbound webhooks, which only need the auth token. */
  get twilioAuthToken(): string | undefined {
    return process.env.TWILIO_AUTH_TOKEN || undefined;
  },
  /** The audience Pub/Sub puts in its push OIDC tokens (the push endpoint's URL). */
  get pushAudience(): string | undefined {
    return process.env.NOTIFY_PUSH_AUDIENCE || undefined;
  },
  /** The service account Pub/Sub signs push tokens as. */
  get pushServiceAccount(): string | undefined {
    return process.env.NOTIFY_PUSH_SERVICE_ACCOUNT || undefined;
  },
};

let unsubscribeKey: string | undefined;

/** The key that signs unsubscribe links. */
export function getUnsubscribeKey(): string {
  unsubscribeKey ??= secret(
    "NOTIFY_UNSUBSCRIBE_KEY",
    createHash("sha256").update("foto-log-dev-NOTIFY_UNSUBSCRIBE_KEY").digest("base64"),
  );
  return unsubscribeKey;
}

/** Absolute URL of a path on the site, for messages. */
export function absoluteUrl(path: string): string {
  return `${baseUrl}${path}`;
}

/** The public URL a webhook was sent to, as the sender signed it (not the internal one behind the load balancer). */
export function publicRequestUrl(request: Request): string {
  const url = new URL(request.url);
  return `${baseUrl}${url.pathname}${url.search}`;
}

export { isProduction };
