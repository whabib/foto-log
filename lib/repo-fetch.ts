import "server-only";
import { type Actor, resolveActor } from "@/lib/identity";
import { fetchFromPds } from "@/lib/safe-fetch";

/**
 * What a PDS answers (as a 400) for an account that isn't there any more:
 * after a member moves to another PDS, their old one keeps the account
 * deactivated, or deletes it.
 */
const GONE_ERRORS = new Set(["AccountDeactivated", "RepoDeactivated", "RepoNotFound", "AccountNotFound"]);

async function saysAccountGone(res: Response): Promise<boolean> {
  if (res.status !== 400) return false;
  try {
    const body = (await res.clone().json()) as { error?: unknown };
    return typeof body.error === "string" && GONE_ERRORS.has(body.error);
  } catch {
    return false;
  }
}

/**
 * Fetches `url(actor.pds)` from the account's PDS. Account lookups are
 * cached for up to an hour, so right after a member moves to another PDS
 * `actor.pds` can still be the old one. If that PDS says the account isn't
 * there, looks the DID up again without the cache and, if it now lives on
 * another PDS, fetches from that one instead. Returns the response and the
 * actor it came from, so callers reading several pages keep to the new PDS.
 */
export async function fetchFromRepo(
  actor: Actor,
  url: (pds: URL) => URL,
  fetcher: (url: URL) => Promise<Response> = fetchFromPds,
): Promise<{ res: Response; actor: Actor }> {
  const res = await fetcher(url(actor.pds));
  if (!(await saysAccountGone(res))) return { res, actor };
  const fresh = await resolveActor(actor.did, { fresh: true });
  if (!fresh || fresh.pds.href === actor.pds.href) return { res, actor };
  await res.body?.cancel();
  return { res: await fetcher(url(fresh.pds)), actor: fresh };
}
