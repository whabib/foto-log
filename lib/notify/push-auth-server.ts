import "server-only";
import { OAuth2Client } from "google-auth-library";
import { log } from "@/lib/log";
import { notifyConfig } from "./config-server";

let client: OAuth2Client | undefined;

/**
 * Whether a Pub/Sub push request carries a valid OIDC token: signed by
 * Google, for NOTIFY_PUSH_AUDIENCE, as the service account
 * NOTIFY_PUSH_SERVICE_ACCOUNT. Without both settings nothing is accepted.
 */
export async function verifyPushRequest(authorization: string | null): Promise<boolean> {
  const audience = notifyConfig.pushAudience;
  const email = notifyConfig.pushServiceAccount;
  if (!audience || !email) return false;
  const token = /^Bearer (.+)$/.exec(authorization ?? "")?.[1];
  if (!token) return false;
  client ??= new OAuth2Client();
  try {
    const ticket = await client.verifyIdToken({ idToken: token, audience });
    const payload = ticket.getPayload();
    return payload?.email === email && payload.email_verified === true;
  } catch (err) {
    log.warn("Pub/Sub push with an invalid token", { err: (err as Error).message });
    return false;
  }
}
