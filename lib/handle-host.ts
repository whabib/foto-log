/**
 * What to call a member's handle, from where their account is hosted: their
 * PDS (or entryway) URL. foto-log's own PDS gives "foto-log handle", Bluesky's
 * servers "Bluesky handle", anything else just "handle".
 */
export function handleKind(pds: string | URL | null | undefined): string {
  if (!pds) return "handle";
  let host: string;
  try {
    host = new URL(pds).hostname.toLowerCase();
  } catch {
    return "handle";
  }
  if (host === "pds.foto-log.com") return "foto-log handle";
  if (host === "bsky.social" || host.endsWith(".bsky.network") || host.endsWith(".bsky.social")) return "Bluesky handle";
  return "handle";
}

/** Whether an account's PDS URL is foto-log's own PDS, pds.foto-log.com. */
export function isFotoLogPds(pds: string | URL | null | undefined): boolean {
  return handleKind(pds) === "foto-log handle";
}
