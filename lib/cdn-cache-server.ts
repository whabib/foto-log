import "server-only";
import { GoogleAuth } from "google-auth-library";
import { log } from "@/lib/log";

/**
 * Drops cached copies of proxied images from Cloud CDN, for content that
 * was removed after the CDN cached it (it keeps proxied images for
 * a day). Needs CDN_URL_MAP (the HTTPS load balancer's URL map) and
 * permission to invalidate it (docs/infra.md, Moderation labels). Without
 * them, or if the call fails, it logs and returns: the content is already
 * gone from pages, and a cached image stays reachable only by its URL.
 */
let auth: GoogleAuth | null = null;

/** The index run waits for this while holding its lock, so it can't be left to stall. */
const INVALIDATE_MS = 5_000;

async function invalidate(path: string): Promise<void> {
  const urlMap = process.env.CDN_URL_MAP;
  if (!urlMap) {
    log.info("CDN cache not invalidated: CDN_URL_MAP isn't set", { path });
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`No answer within ${INVALIDATE_MS} ms`)), INVALIDATE_MS);
    });
    // Covers getting the project and a token too, not just the request.
    await Promise.race([send(urlMap, path), timedOut]);
    log.info("CDN cache invalidated", { path });
  } catch (err) {
    log.warn("Couldn't invalidate the CDN cache", { path, err });
  } finally {
    clearTimeout(timer);
  }
}

async function send(urlMap: string, path: string): Promise<void> {
  auth ??= new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const project = await auth.getProjectId();
  const client = await auth.getClient();
  await client.request({
    url: `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(project)}/global/urlMaps/${encodeURIComponent(urlMap)}/invalidateCache`,
    method: "POST",
    data: { path },
    timeout: INVALIDATE_MS,
  });
}

/** Every proxied image of an account's (a removed fotolog). */
export function invalidateAccountImages(did: string): Promise<void> {
  return invalidate(`/api/blob/${encodeURIComponent(did)}/*`);
}

/** One proxied image and its thumbnail (a removed photo). Cloud CDN only takes a wildcard after a slash, so both exact paths. */
export async function invalidateImage(did: string, cid: string): Promise<void> {
  const path = `/api/blob/${encodeURIComponent(did)}/${encodeURIComponent(cid)}`;
  await Promise.all([invalidate(path), invalidate(`${path}/thumb`)]);
}
