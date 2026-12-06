import "server-only";
import { type Actor, resolveActor } from "@/lib/identity";
import { fetchFromPds } from "@/lib/safe-fetch";
import { TtlCache } from "@/lib/ttl-cache";

/**
 * What a PDS answers (as a 400) for an account that isn't there any more:
 * after a member moves to another PDS, their old one keeps the account
 * deactivated, or deletes it. These always mean the account should be
 * looked up again.
 */
const GONE_ERRORS = new Set(["AccountDeactivated", "RepoDeactivated", "RepoNotFound", "AccountNotFound"]);

/**
 * Answers that may also mean the account isn't on that PDS: listRecords
 * answers InvalidRequest ("Could not find repo") for a repo it doesn't
 * hold, and getRecord can fall back to the AppView and answer
 * RecordNotFound. They're also everyday answers (a record that isn't set),
 * so they only lead to a fresh lookup once every RECHECK_MS per account.
 */
const MAYBE_GONE_ERRORS = new Set(["InvalidRequest", "RecordNotFound"]);
const RECHECK_MS = 10 * 60 * 1000;
const rechecked = new TtlCache<string, true>(RECHECK_MS, 10_000);

async function errorName(res: Response): Promise<string | null> {
  if (res.status !== 400) return null;
  try {
    const body = (await res.clone().json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

async function shouldLookUpAgain(did: string, res: Response): Promise<boolean> {
  const error = await errorName(res);
  if (!error) return false;
  if (GONE_ERRORS.has(error)) return true;
  if (!MAYBE_GONE_ERRORS.has(error) || rechecked.get(did)) return false;
  rechecked.set(did, true);
  return true;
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
  if (!(await shouldLookUpAgain(actor.did, res))) return { res, actor };
  const fresh = await resolveActor(actor.did, { fresh: true });
  if (!fresh || fresh.pds.href === actor.pds.href) return { res, actor };
  await res.body?.cancel();
  return { res: await fetcher(url(fresh.pds)), actor: fresh };
}
