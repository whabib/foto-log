import "server-only";
import { canServeBlobsOf } from "@/lib/blob-proxy-server";
import { baseUrl } from "@/lib/config";
import { cdnImageUrl, imageUrl } from "@/lib/photos/urls";

/**
 * The absolute URL of a photo for link previews (OpenGraph). Crawlers can't
 * fall back the way pages do, so accounts our image proxy won't serve (not
 * yet foto-log members) get Bluesky's CDN copy instead.
 */
export async function ogImageUrl(did: string, cid: string): Promise<string> {
  const ours = await canServeBlobsOf(did).catch(() => false);
  return ours ? `${baseUrl}${imageUrl(did, cid)}` : cdnImageUrl(did, cid);
}
