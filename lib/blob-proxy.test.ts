import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import * as json from "multiformats/codecs/json";
import { sha256 } from "multiformats/hashes/sha2";
import { describe, expect, it } from "vitest";
import { bytesMatchCid, parseBlobParams, sniffImageType } from "./blob-proxy";

const blobCid = async (bytes: Uint8Array) => CID.create(1, raw.code, await sha256.digest(bytes));
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";

describe("parseBlobParams", () => {
  it("accepts did:plc and did:web with a raw sha-256 CIDv1", async () => {
    const cid = (await blobCid(JPEG)).toString();
    expect(parseBlobParams(DID, cid)?.cid.toString()).toBe(cid);
    expect(parseBlobParams("did:web:example.com", cid)?.did).toBe("did:web:example.com");
    // A did:web with a port keeps its own percent escape; params arrive decoded and aren't decoded again.
    expect(parseBlobParams("did:web:example.com%3A8443", cid)?.did).toBe("did:web:example.com%3A8443");
  });

  it("rejects other DIDs and malformed input", async () => {
    const cid = (await blobCid(JPEG)).toString();
    expect(parseBlobParams("did:key:z6Mkabc", cid)).toBeNull();
    expect(parseBlobParams("alice.bsky.social", cid)).toBeNull();
    expect(parseBlobParams("did:plc:", cid)).toBeNull();
    expect(parseBlobParams(DID, "not-a-cid")).toBeNull();
    expect(parseBlobParams(DID, "")).toBeNull();
  });

  it("rejects CIDs that aren't ATProto blob CIDs, or not in canonical form", async () => {
    const digest = await sha256.digest(JPEG);
    expect(parseBlobParams(DID, CID.create(1, json.code, digest).toString())).toBeNull();
    expect(parseBlobParams(DID, CID.createV0(digest).toString())).toBeNull();
    const cid = CID.create(1, raw.code, digest);
    expect(parseBlobParams(DID, cid.toString().toUpperCase())).toBeNull();
  });
});

describe("bytesMatchCid", () => {
  it("is true only for the bytes the CID names", async () => {
    const cid = await blobCid(JPEG);
    expect(await bytesMatchCid(cid, JPEG)).toBe(true);
    const other = JPEG.slice();
    other[9] ^= 1;
    expect(await bytesMatchCid(cid, other)).toBe(false);
    expect(await bytesMatchCid(cid, new Uint8Array())).toBe(false);
  });
});

describe("sniffImageType", () => {
  const bytes = (...parts: (string | number[])[]) =>
    new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

  it("recognizes JPEG, PNG, GIF, WebP and AVIF", () => {
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe("image/png");
    expect(sniffImageType(bytes("GIF89a", [1, 0]))).toBe("image/gif");
    expect(sniffImageType(bytes("GIF87a"))).toBe("image/gif");
    expect(sniffImageType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(bytes([0, 0, 0, 0x1c], "ftypavif", [0, 0, 0, 0], "avifmif1miaf"))).toBe("image/avif");
    expect(sniffImageType(bytes([0, 0, 0, 0x18], "ftypmif1", [0, 0, 0, 0], "mif1avif"))).toBe("image/avif");
  });

  it("refuses SVG, HTML and everything else", () => {
    expect(sniffImageType(bytes('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
    expect(sniffImageType(bytes("<?xml version"))).toBeNull();
    expect(sniffImageType(bytes("<!doctype html>"))).toBeNull();
    expect(sniffImageType(bytes("RIFF", [0, 0, 0, 0], "WAVEfmt "))).toBeNull();
    expect(sniffImageType(bytes([0, 0, 0, 0x18], "ftypisom", [0, 0, 0, 0], "isommp41"))).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});
