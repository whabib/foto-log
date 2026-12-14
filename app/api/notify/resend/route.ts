import { log } from "@/lib/log";
import { disableEmail } from "@/lib/notify/channels-server";
import { notifyConfig } from "@/lib/notify/config-server";
import { validSvixSignature } from "@/lib/notify/signatures";

export const dynamic = "force-dynamic";

/**
 * Resend's webhook: a hard bounce or a spam complaint stops email to that
 * address, which the settings page then shows. Checked against the
 * svix-signature header with RESEND_WEBHOOK_SECRET.
 */
export async function POST(request: Request) {
  const secret = notifyConfig.resendWebhookSecret;
  if (!secret) return new Response("Not configured", { status: 503 });
  const body = await request.text();
  const ok = validSvixSignature(
    secret,
    {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    },
    body,
  );
  if (!ok) {
    log.warn("Resend webhook with a bad signature");
    return new Response("Forbidden", { status: 403 });
  }
  let event: { type?: unknown; data?: { to?: unknown } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const reason = event.type === "email.bounced" ? "bounce" : event.type === "email.complained" ? "complaint" : null;
  if (!reason) return Response.json({ ok: true, ignored: event.type ?? null });
  const to = Array.isArray(event.data?.to) ? event.data.to.filter((a): a is string => typeof a === "string") : [];
  try {
    let changed = 0;
    for (const address of to) changed += await disableEmail(address, reason);
    log.info("Stopped notification emails to an address", { reason, changed });
  } catch (err) {
    log.error("Couldn't record an email bounce or complaint", { reason, err });
    return new Response("Error", { status: 500 });
  }
  return Response.json({ ok: true });
}
