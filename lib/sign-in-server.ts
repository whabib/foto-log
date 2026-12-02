import "server-only";
import { isValidDid, isValidHandle } from "@atproto/syntax";
import { didForName } from "@/lib/fotolog-name-server";
import { looksLikeName } from "@/lib/fotolog-name";

/**
 * What to sign in with for what someone typed on a sign-in page: a handle
 * or DID as given, or, for a Fotolog name (one word, no dot), the DID of
 * the member who has it, so the sign-in goes to their own PDS. Names are
 * matched case-insensitively. Returns "" for a blank entry (sign in on
 * Bluesky) and null for anything that isn't a handle, a DID, or a member's
 * Fotolog name, the same answer whether or not the name looks valid.
 */
export async function signInTarget(input: string): Promise<string | null> {
  const trimmed = input.trim().replace(/^@/, "");
  // Handles and names are case-insensitive; DIDs (e.g. did:web paths) can be case-sensitive.
  if (isValidDid(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (!lower) return "";
  if (isValidHandle(lower)) return lower;
  if (looksLikeName(lower)) return await didForName(lower);
  return null;
}
