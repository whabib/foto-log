import { log } from "@/lib/log";
import { setSmsOptOut } from "@/lib/notify/channels-server";
import { notifyConfig, publicRequestUrl } from "@/lib/notify/config-server";
import { smsKeyword, validTwilioSignature } from "@/lib/notify/signatures";

export const dynamic = "force-dynamic";

/** An empty TwiML reply: the Messaging Service's Advanced Opt-Out answers STOP, START and HELP itself. */
function emptyTwiml(): Response {
  return new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', {
    headers: { "content-type": "text/xml" },
  });
}

/**
 * Twilio's inbound-message webhook for the Messaging Service. Twilio stops
 * texting a number that replies STOP on its own; this records it (and
 * START) so the settings page can show it. Requests are checked against
 * X-Twilio-Signature.
 */
export async function POST(request: Request) {
  const authToken = notifyConfig.twilioAuthToken;
  if (!authToken) return new Response("Not configured", { status: 503 });
  const body = await request.text();
  const params = new URLSearchParams(body);
  if (!validTwilioSignature(authToken, publicRequestUrl(request), params.entries(), request.headers.get("x-twilio-signature"))) {
    log.warn("Twilio webhook with a bad signature");
    return new Response("Forbidden", { status: 403 });
  }
  const from = params.get("From") ?? "";
  // Advanced Opt-Out names the keyword it matched; otherwise read the message.
  const optOutType = params.get("OptOutType")?.toLowerCase();
  const keyword = optOutType === "stop" || optOutType === "start" || optOutType === "help" ? optOutType : smsKeyword(params.get("Body") ?? "");
  if (keyword === "stop" || keyword === "start") {
    try {
      const changed = await setSmsOptOut(from, keyword === "stop");
      log.info(keyword === "stop" ? "A number opted out of texts" : "A number opted back in to texts", { changed });
    } catch (err) {
      log.error("Couldn't record a text opt-out", { keyword, err });
      return new Response("Error", { status: 500 });
    }
  }
  return emptyTwiml();
}
