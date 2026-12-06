import "server-only";
import { extractPdsUrl } from "@atproto/oauth-client-node";
import { getOAuthClient } from "@/lib/oauth/client";

export type Actor = { did: string; handle: string | null; pds: URL };

/**
 * Resolves a handle or DID to the account's DID, verified handle and PDS.
 * Returns null if it can't be resolved. Lookups are cached (DID documents
 * for an hour); `fresh` skips the cache and refreshes it, for when the
 * account may have just changed its handle or moved to another PDS.
 */
export async function resolveActor(actor: string, opts: { fresh?: boolean } = {}): Promise<Actor | null> {
  try {
    const client = await getOAuthClient();
    const info = await client.identityResolver.resolve(actor, opts.fresh ? { noCache: true } : undefined);
    return {
      did: info.did,
      handle: info.handle === "handle.invalid" ? null : info.handle,
      pds: extractPdsUrl(info.didDoc),
    };
  } catch {
    return null;
  }
}
