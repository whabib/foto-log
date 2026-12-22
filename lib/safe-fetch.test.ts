import { describe, expect, it, vi } from "vitest";
import { fetchBlobFromPds, fetchFromPds } from "./safe-fetch";

describe("fetchFromPds", () => {
  it.each([
    "http://127.0.0.1:8080/xrpc/x",
    "https://169.254.169.254/computeMetadata/v1/",
    "https://10.0.0.1/xrpc/x",
    "https://[::1]/xrpc/x",
    "https://localhost/xrpc/x",
  ])("refuses internal destination %s", async (url) => {
    await expect(fetchFromPds(new URL(url))).rejects.toThrow();
  });
});

describe("fetchBlobFromPds", () => {
  const redirect = (to: string) => new Response(null, { status: 307, headers: { location: to } });

  it("follows a PDS's redirect to its object storage", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(redirect("https://bucket.example.com/blocks/x?sig=1"))
      .mockResolvedValueOnce(new Response("bytes"));
    const res = await fetchBlobFromPds(new URL("https://pds.example.com/xrpc/com.atproto.sync.getBlob"), fetcher);
    expect(await res.text()).toBe("bytes");
    expect(String(fetcher.mock.calls[1][0])).toBe("https://bucket.example.com/blocks/x?sig=1");
    expect(fetcher.mock.calls[1][1]).toMatchObject({ redirect: "manual" });
  });

  it("refuses non-https redirects and long chains", async () => {
    const start = new URL("https://pds.example.com/b");
    await expect(fetchBlobFromPds(start, vi.fn().mockResolvedValue(redirect("http://bucket.example.com/x")))).rejects.toThrow();
    await expect(fetchBlobFromPds(start, vi.fn().mockResolvedValue(redirect("https://loop.example.com/x")))).rejects.toThrow();
    await expect(fetchBlobFromPds(start, vi.fn().mockResolvedValue(new Response(null, { status: 302 })))).rejects.toThrow();
  });

  it("refuses a redirect to an internal address", async () => {
    // The real fetcher follows to 127.0.0.1, which the SSRF protection refuses.
    await expect(fetchBlobFromPds(new URL("https://127.0.0.1/x"))).rejects.toThrow();
  });
});
