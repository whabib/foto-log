import { log } from "@/lib/log";
import { unsubscribe } from "@/lib/notify/channels-server";
import { readToken } from "@/lib/notify/links-server";

export const dynamic = "force-dynamic";

/**
 * Turns off one kind of notification email, from a signed token: the
 * List-Unsubscribe one-click POST mail apps send (RFC 8058), or the button
 * on /unsubscribe. No sign-in needed; the token says whose and what.
 */
export async function POST(request: Request) {
  const target = readToken(new URL(request.url).searchParams.get("t"));
  if (!target) return new Response("That unsubscribe link isn't valid.", { status: 400 });
  try {
    await unsubscribe(target);
  } catch (err) {
    log.error("Unsubscribing failed", { ...target, err });
    return new Response("Something went wrong. Please try again.", { status: 500 });
  }
  const body = await request.text().catch(() => "");
  if (body.includes("List-Unsubscribe=One-Click")) return new Response("Unsubscribed.", { status: 200 });
  // From the page's button: show it done.
  return new Response(null, { status: 303, headers: { Location: `/unsubscribe?done=${target.event}` } });
}
