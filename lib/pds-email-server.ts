import "server-only";
import { emailFromSession } from "@/lib/notify/pds-email";
import { agentFor } from "@/lib/photos/server";

/** How long the settings page waits for the PDS before showing an empty field. */
const TIMEOUT_MS = 3000;

/**
 * The email address on `did`'s account, read from their PDS with their
 * OAuth session, to prefill Settings → Notifications. Only a suggestion:
 * it isn't stored, and the member still confirms it with our code. Null if
 * the session wasn't granted the email permission, the PDS doesn't answer
 * in time, or anything else goes wrong; nothing is logged, since the
 * address must not end up in logs and a miss only leaves the field empty.
 */
export async function pdsAccountEmail(did: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const read = (async () => {
      const agent = await agentFor(did);
      const { data } = await agent.com.atproto.server.getSession(undefined, { signal: controller.signal });
      return emailFromSession(data);
    })();
    // Restoring the session can refresh tokens, which the signal doesn't cover.
    const timeout = new Promise<null>((resolve) => controller.signal.addEventListener("abort", () => resolve(null)));
    return await Promise.race([read.catch(() => null), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
