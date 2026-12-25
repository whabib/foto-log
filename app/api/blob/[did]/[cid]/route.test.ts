import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { beforeEach, describe, expect, it, vi } from "vitest";

const canServeBlobsOf = vi.fn();
const resolveActor = vi.fn();
const fetchBlobFromPds = vi.fn();
const isImageBlocked = vi.fn<(did: string, cid: string) => Promise<boolean>>(async () => false);
vi.mock("@/lib/blob-proxy-server", () => ({
  canServeBlobsOf: (did: string) => canServeBlobsOf(did),
}));
vi.mock("@/lib/moderation-server", () => ({
  isImageBlocked: (did: string, cid: string) => isImageBlocked(did, cid),
}));
vi.mock("@/lib/identity", () => ({ resolveActor: (did: string) => resolveActor(did) }));
vi.mock("@/lib/safe-fetch", () => ({ fetchBlobFromPds: (url: URL) => fetchBlobFromPds(url) }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const { GET } = await import("./route");
const { blobProxyPath } = await import("@/lib/photos/urls");

const DID = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const cidOf = async (bytes: Uint8Array) => CID.create(1, raw.code, await sha256.digest(bytes)).toString();
const get = (did: string, cid: string) =>
  GET(new Request(`https://foto-log.com/api/blob/${did}/${cid}`), {
    params: Promise.resolve({ did, cid }),
  } as never);

/** Requests `path` the way Next routes it: each dynamic segment percent-decoded once. */
const getPath = (path: string) => {
  const [did, cid] = path.split("/").slice(3).map(decodeURIComponent);
  return GET(new Request(`https://foto-log.com${path}`), { params: Promise.resolve({ did, cid }) } as never);
};

describe("GET /api/blob/[did]/[cid]", () => {
  beforeEach(() => {
    canServeBlobsOf.mockReset().mockResolvedValue(true);
    resolveActor.mockReset().mockResolvedValue({ did: DID, handle: "alice.test", pds: new URL("https://pds.example") });
    fetchBlobFromPds.mockReset();
  });

  it("serves a member's blob from their PDS with immutable caching and locked-down headers", async () => {
    const cid = await cidOf(JPEG);
    // The PDS's own type is ignored in favor of the sniffed one.
    fetchBlobFromPds.mockResolvedValue(new Response(JPEG, { headers: { "content-type": "text/html" } }));
    const res = await get(DID, cid);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=86400, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("content-disposition")).toBe("inline");
    const url = fetchBlobFromPds.mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe("https://pds.example/xrpc/com.atproto.sync.getBlob");
    expect(url.searchParams.get("did")).toBe(DID);
    expect(url.searchParams.get("cid")).toBe(cid);
  });

  it.each([DID, "did:web:example.com%3A8443"])("round-trips %s from blobProxyPath to the PDS request", async (did) => {
    const cid = await cidOf(JPEG);
    fetchBlobFromPds.mockResolvedValue(new Response(JPEG));
    const res = await getPath(blobProxyPath(did, cid));
    expect(res.status).toBe(200);
    expect(canServeBlobsOf).toHaveBeenCalledWith(did);
    expect(resolveActor).toHaveBeenCalledWith(did);
    expect((fetchBlobFromPds.mock.calls[0][0] as URL).searchParams.get("did")).toBe(did);
  });

  it("rejects bad DIDs and CIDs with 400 before touching the database", async () => {
    const cid = await cidOf(JPEG);
    expect((await get("did:key:z6Mkabc", cid)).status).toBe(400);
    expect((await get(DID, "nope")).status).toBe(400);
    expect(canServeBlobsOf).not.toHaveBeenCalled();
  });

  it("404s for accounts that aren't servable members, with a short cache", async () => {
    canServeBlobsOf.mockResolvedValue(false);
    const res = await get(DID, await cidOf(JPEG));
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(fetchBlobFromPds).not.toHaveBeenCalled();
  });

  it("404s for a photo that moderation removed, without fetching it", async () => {
    isImageBlocked.mockResolvedValueOnce(true);
    const res = await get(DID, await cidOf(JPEG));
    expect(res.status).toBe(404);
    expect(fetchBlobFromPds).not.toHaveBeenCalled();
  });

  it("404s a photo removed while it was being downloaded", async () => {
    fetchBlobFromPds.mockResolvedValue(new Response(JPEG));
    isImageBlocked.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const res = await get(DID, await cidOf(JPEG));
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("404s when the PDS doesn't have the blob", async () => {
    fetchBlobFromPds.mockResolvedValue(new Response("{}", { status: 400 }));
    expect((await get(DID, await cidOf(JPEG))).status).toBe(404);
  });

  it("502s when the bytes don't match the CID", async () => {
    const other = JPEG.slice();
    other[11] = 2;
    fetchBlobFromPds.mockResolvedValue(new Response(other));
    const res = await get(DID, await cidOf(JPEG));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("415s for blobs that aren't a served image type, even with a matching CID", async () => {
    fetchBlobFromPds.mockResolvedValue(new Response(SVG, { headers: { "content-type": "image/svg+xml" } }));
    const res = await get(DID, await cidOf(SVG));
    expect(res.status).toBe(415);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  });

  it("502s when the PDS can't be resolved, fails, or the fetch throws", async () => {
    const cid = await cidOf(JPEG);
    resolveActor.mockResolvedValueOnce(null);
    expect((await get(DID, cid)).status).toBe(502);
    fetchBlobFromPds.mockResolvedValueOnce(new Response("", { status: 500 }));
    expect((await get(DID, cid)).status).toBe(502);
    fetchBlobFromPds.mockRejectedValueOnce(new Error("too big"));
    expect((await get(DID, cid)).status).toBe(502);
  });

  it("500s without caching when something unexpected breaks", async () => {
    canServeBlobsOf.mockRejectedValue(new Error("db down"));
    const res = await get(DID, await cidOf(JPEG));
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
