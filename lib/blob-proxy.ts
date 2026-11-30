import { isValidDid } from "@atproto/syntax";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";

/**
 * The checks behind the image fallback proxy (app/api/blob/[did]/[cid]),
 * kept free of server-only imports so they can be tested alone.
 */

/**
 * Largest blob the proxy serves. foto-log's own uploads (photos and member
 * page images) are capped at MAX_IMAGE_BYTES (1 MB) and Bluesky's image
 * limit is close to that; 5 MB leaves room without letting a PDS make us
 * hold big files in memory.
 */
export const MAX_BLOB_BYTES = 5 * 1024 * 1024;

export type ImageType = "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";

/**
 * The DID and CID of a proxy request, or null if either is malformed. Only
 * did:plc and did:web accounts (the ones ATProto supports), and only CIDs
 * of the kind ATProto blobs have: CIDv1, raw codec, sha-256.
 */
export function parseBlobParams(didParam: string, cidParam: string): { did: string; cid: CID } | null {
  const did = decode(didParam);
  const cidText = decode(cidParam);
  if (!did || !cidText) return null;
  if (!isValidDid(did) || !(did.startsWith("did:plc:") || did.startsWith("did:web:"))) return null;
  let cid: CID;
  try {
    cid = CID.parse(cidText);
  } catch {
    return null;
  }
  if (cid.version !== 1 || cid.code !== raw.code || cid.multihash.code !== sha256.code) return null;
  // Only the canonical (base32) spelling, so each blob has one URL and one cache entry.
  if (cid.toString() !== cidText) return null;
  return { did, cid };
}

function decode(param: string): string | null {
  try {
    return decodeURIComponent(param);
  } catch {
    return null;
  }
}

/** Whether `bytes` hash to `cid`, so they're the blob that was asked for. */
export async function bytesMatchCid(cid: CID, bytes: Uint8Array): Promise<boolean> {
  if (cid.multihash.code !== sha256.code) return false;
  const digest = await sha256.digest(bytes);
  const want = cid.multihash.digest;
  if (digest.digest.length !== want.length) return false;
  for (let i = 0; i < want.length; i++) if (digest.digest[i] !== want[i]) return false;
  return true;
}

function startsWith(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/**
 * The image type from the file's first bytes, or null if it isn't one we
 * serve. The PDS's Content-Type isn't trusted: anything not a JPEG, PNG,
 * WebP, GIF or AVIF (SVG and HTML above all) is refused.
 */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  if (isAvif(bytes)) return "image/avif";
  return null;
}

/** An ISO-BMFF file whose ftyp box names avif or avis as its major or a compatible brand. */
function isAvif(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, ascii("ftyp"), 4)) return false;
  const size = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  if (size < 16 || size > bytes.length) return false;
  const brands = [ascii("avif"), ascii("avis")];
  // Major brand at 8, minor version at 12, compatible brands from 16.
  for (let off = 8; off + 4 <= size; off += off === 8 ? 8 : 4) {
    if (brands.some((b) => startsWith(bytes, b, off))) return true;
  }
  return false;
}
