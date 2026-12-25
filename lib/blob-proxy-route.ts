import "server-only";
import { bytesMatchCid, MAX_BLOB_BYTES, parseBlobParams, sniffImageType } from "@/lib/blob-proxy";
import { canServeBlobsOf } from "@/lib/blob-proxy-server";
import { resolveActor } from "@/lib/identity";
import { log } from "@/lib/log";
import { isImageBlocked } from "@/lib/moderation-server";
import { fetchFromRepo } from "@/lib/repo-fetch";
import { fetchBlobFromPds } from "@/lib/safe-fetch";
import { makeThumbnail, ThumbnailBusy, withThumbnailSlot } from "@/lib/blob-thumb";

/** Long enough for the CDN to absorb retries of a failing image, short enough to recover quickly. */
const ERROR_CACHE = "public, max-age=60";
/**
 * Browsers keep an image for a year; the CDN for a day, which bounds how
 * long it can serve one that was removed, if invalidating it failed or
 * raced with a response on its way there.
 */
const IMAGE_CACHE = "public, max-age=31536000, s-maxage=86400, immutable";

function fail(status: number, cacheControl: string, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * foto-log's image proxy: serves an image blob from a foto-log member's own
 * PDS (com.atproto.sync.getBlob), as is or, with `thumb`, as a JPEG
 * thumbnail. Pages load images from here first and fall back to Bluesky's
 * CDN. The bytes are checked against the CID in the URL, so a response
 * never changes and is cached for long (IMAGE_CACHE).
 */
export async function serveBlob(params: { did: string; cid: string }, opts: { thumb: boolean }): Promise<Response> {
  const parsed = parseBlobParams(params.did, params.cid);
  if (!parsed) return fail(400, ERROR_CACHE, "Bad DID or CID.");
  const { did, cid } = parsed;
  const cidText = cid.toString();
  const refuse = (status: number, reason: string, extra?: Record<string, unknown>) => {
    log.warn("Image proxy refused a blob", { did, cid: cidText, thumb: opts.thumb, reason, status, ...extra });
    return fail(status, ERROR_CACHE, status === 404 ? "Not found." : status === 415 ? "Not an image." : "Couldn't fetch that image.");
  };

  try {
    if (!(await canServeBlobsOf(did))) return refuse(404, "not_member");
    if (await isImageBlocked(did, cidText)) return refuse(404, "removed");
    if (!opts.thumb) return await fetchAndServe();
    // A thumbnail holds a slot from the download on, so a burst can't buffer
    // many blobs or reach PDSes past the limit; turned away, the page falls back.
    try {
      return await withThumbnailSlot(fetchAndServe);
    } catch (err) {
      if (!(err instanceof ThumbnailBusy)) throw err;
      log.warn("Image proxy turned away a thumbnail: too many in progress", { did, cid: cidText });
      return fail(503, "no-store", "Busy, try again shortly.");
    }
  } catch (err) {
    log.error("Image proxy failed", { did, cid: cidText, thumb: opts.thumb, reason: "internal", err });
    return fail(500, "no-store", "Something went wrong.");
  }

  async function fetchAndServe(): Promise<Response> {
    const actor = await resolveActor(did);
    if (!actor) return refuse(502, "unresolved");

    const url = (pds: URL) => {
      const u = new URL("/xrpc/com.atproto.sync.getBlob", pds);
      u.searchParams.set("did", did);
      u.searchParams.set("cid", cidText);
      return u;
    };
    let res: Response;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      ({ res } = await fetchFromRepo(actor, url, fetchBlobFromPds));
      if (res.status === 400 || res.status === 404) {
        await res.body?.cancel();
        return refuse(404, "pds_not_found", { pdsStatus: res.status });
      }
      if (!res.ok) {
        await res.body?.cancel();
        return refuse(502, "pds_error", { pdsStatus: res.status });
      }
      const length = Number(res.headers.get("content-length"));
      if (length > MAX_BLOB_BYTES) {
        await res.body?.cancel();
        return refuse(502, "too_large", { length });
      }
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      return refuse(502, "fetch_failed", { err });
    }
    if (bytes.byteLength > MAX_BLOB_BYTES) return refuse(502, "too_large", { length: bytes.byteLength });
    if (!(await bytesMatchCid(cid, bytes))) return refuse(502, "cid_mismatch");
    const type = sniffImageType(bytes);
    if (!type) return refuse(415, "not_image", { pdsType: res.headers.get("content-type") });

    let body = bytes;
    let bodyType: string = type;
    if (opts.thumb) {
      try {
        body = await makeThumbnail(bytes);
        bodyType = "image/jpeg";
      } catch (err) {
        return refuse(415, "undecodable", { type, err });
      }
    }

    // Again, now that the bytes are here: it may have been removed (and the
    // CDN invalidated) during the download.
    if (await isImageBlocked(did, cidText)) return refuse(404, "removed");

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": bodyType,
        "Content-Length": String(body.byteLength),
        "Cache-Control": IMAGE_CACHE,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
      },
    });
  }
}
