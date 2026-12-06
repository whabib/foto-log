import "server-only";
import { safeFetchWrap } from "@atproto-labs/fetch-node";

const safeFetch = safeFetchWrap({
  // Blocks loopback, private and link-local destinations at connection time.
  ssrfProtection: true,
  allowIpHost: false,
  responseMaxSize: 1024 * 1024,
  timeout: 8000,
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
const safeBlobFetch = safeFetchWrap({
  ssrfProtection: true,
  allowIpHost: false,
  responseMaxSize: 5 * 1024 * 1024,
  timeout: 15000,
});

/** Like fetchFromPds, for image blobs up to 5 MB (MAX_BLOB_BYTES in lib/blob-proxy.ts). */
export function fetchBlobFromPds(url: URL): Promise<Response> {
  return safeBlobFetch(url, { redirect: "error", cache: "no-store" });
}
