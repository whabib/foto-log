import { log } from "@/lib/log";
import { handleEvent, RetryableNotifyError } from "@/lib/notify/consume-server";
import { parsePushBody } from "@/lib/notify/events";
import { verifyPushRequest } from "@/lib/notify/push-auth-server";

export const dynamic = "force-dynamic";

/**
 * The Pub/Sub push endpoint for topic foto-log-notify-events
 * (docs/infra.md). Checks the push's OIDC token, then sends the event's
 * notifications. A 2xx acks the message; a retryable send failure answers
 * 503 so Pub/Sub redelivers with backoff (and dead-letters it after 5
 * tries). A malformed event is acked and logged, since retrying can't fix it.
 */
export async function POST(request: Request) {
  if (!(await verifyPushRequest(request.headers.get("authorization")))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = await request.json().catch(() => null);
  const event = parsePushBody(body);
  if (!event) {
    log.warn("Notification event that isn't one; acking it", {
      messageId: (body as { message?: { messageId?: unknown } } | null)?.message?.messageId ?? null,
    });
    return new Response(null, { status: 204 });
  }
  try {
    const outcomes = await handleEvent(event);
    return Response.json({ ok: true, ...outcomes });
  } catch (err) {
    if (err instanceof RetryableNotifyError) return new Response("Retry", { status: 503 });
    log.error("Handling a notification event failed", { type: event.type, err });
    return new Response("Error", { status: 500 });
  }
}
