import { normalizeEmail } from "./address";

/**
 * The account email in a com.atproto.server.getSession response, as an
 * address to prefill, or null. The PDS includes `email` only when the
 * session was granted `account:email` (or `transition:email`); sessions
 * from before foto-log asked for it get none.
 */
export function emailFromSession(data: unknown): string | null {
  const email = (data as { email?: unknown } | null)?.email;
  return typeof email === "string" ? normalizeEmail(email) : null;
}
