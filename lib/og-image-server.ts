import "server-only";
import { canServeBlobsOf } from "@/lib/blob-proxy-server";
import { baseUrl } from "@/lib/config";
import { cdnImageUrl, imageUrl, ownImagesFirst } from "@/lib/photos/urls";

/**
 * The absolute URL of a photo for link previews (OpenGraph): Bluesky's CDN
 * copy, or with IMAGE_SOURCE=foto-log our own. Crawlers can't fall back the
 * way pages do, so accounts our image proxy won't serve (not yet foto-log
 * members) always get Bluesky's.
 */
export async function ogImageUrl(did: string, cid: string): Promise<string> {
  const ours = ownImagesFirst() && (await canServeBlobsOf(did).catch(() => false));
  return ours ? `${baseUrl}${imageUrl(did, cid)}` : cdnImageUrl(did, cid);
}
