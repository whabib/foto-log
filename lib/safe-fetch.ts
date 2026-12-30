import "server-only";
import { createSafeFetch } from "@atproto-labs/fetch-node";

const safeFetch = createSafeFetch({
  // Blocks loopback, private and link-local destinations at connection time.
  ssrfProtection: true,
  allowIpHost: false,
  responseMaxSize: 1024 * 1024,
  timeout: 8000,
});

/**
 * For the OAuth client, which uses it for server metadata, token requests and
 * signed-in calls to members' PDSes. Those calls include image uploads of up
 * to 1 MB, hence the longer timeout. The client sets its own redirect mode and
 * a PDS may use any port, but every hop must still be a public https address.
 */
export const oauthSafeFetch = createSafeFetch({
  ssrfProtection: true,
  allowImplicitRedirect: true,
  allowCustomPort: true,
  responseMaxSize: 5 * 1024 * 1024,
  timeout: 60_000,
});

/**
 * Fetches a URL on a server chosen by an account (its PDS) without letting
 * that server point us at internal addresses: private IPs are refused and
 * redirects are errors.
 */
export function fetchFromPds(url: URL): Promise<Response> {
  return safeFetch(url, { redirect: "error", cache: "no-store" });
}

/**
 * Like fetchFromPds, POSTing `body` as JSON, with any extra `headers`. An
 * undefined `body` sends none, for procedures that take no input.
 */
export function postToPds(url: URL, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return safeFetch(url, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    ...(body === undefined
      ? { headers }
      : { headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

// Same protections, with room for image blobs (see MAX_BLOB_BYTES) and a
// little more time to download them.
const safeBlobFetch = createSafeFetch({
  ssrfProtection: true,
  allowIpHost: false,
  responseMaxSize: 5 * 1024 * 1024,
  timeout: 15000,
});

type BlobFetcher = (url: URL, init: RequestInit) => Promise<Response>;

/** Redirects a blob fetch may follow. */
const MAX_BLOB_REDIRECTS = 2;

/**
 * Like fetchFromPds, for image blobs up to 5 MB (MAX_BLOB_BYTES in
 * lib/blob-proxy.ts). Unlike other PDS calls this follows a couple of
 * redirects, each checked the same way: Bluesky's PDSes answer getBlob with
 * a redirect to their object storage. Only https destinations are followed;
 * callers check the bytes against the blob's CID, so where they came from
 * doesn't matter.
 */
export async function fetchBlobFromPds(url: URL, fetcher: BlobFetcher = safeBlobFetch): Promise<Response> {
  let current = url;
  for (let hops = 0; ; hops++) {
    const res = await fetcher(current, { redirect: "manual", cache: "no-store" });
    if (res.status < 300 || res.status >= 400 || res.status === 304) return res;
    const location = res.headers.get("location");
    await res.body?.cancel();
    if (!location || hops >= MAX_BLOB_REDIRECTS) throw new Error(`Too many or empty redirects fetching ${url.host}`);
    const next = new URL(location, current);
    if (next.protocol !== "https:") throw new Error("Blob redirect to a non-https address");
    current = next;
  }
}
