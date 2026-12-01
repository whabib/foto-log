import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchFromPds = vi.fn();
const postToPds = vi.fn();
// Members by recorded handle, for holderOfPdsHandle's fallback.
const memberHandles = new Map<string, string>();
vi.mock("@/lib/db", () => ({
  getDb: async () => ({
    select: () => ({
      from: () => ({
        // eq() is mocked below to hand over the compared value.
        where: (handle: string) => ({
          limit: async () => {
            const did = memberHandles.get(handle);
            return did ? [{ did }] : [];
          },
        }),
      }),
    }),
  }),
}));
const didForName = vi.fn();
const memberName = vi.fn();
const setFotologName = vi.fn();
const isNameHeld = vi.fn();
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: (_col: unknown, value: unknown) => value }));
vi.mock("@/lib/safe-fetch", () => ({
  fetchFromPds: (url: URL) => fetchFromPds(url),
  postToPds: (url: URL, body: unknown) => postToPds(url, body),
}));
vi.mock("@/lib/fotolog-name-server", () => ({
  didForName: (n: string) => didForName(n),
  memberName: (d: string) => memberName(d),
  setFotologName: (d: string, n: string) => setFotologName(d, n),
}));
vi.mock("@/lib/account-delete-server", () => ({ isNameHeld: (n: string, d?: string) => isNameHeld(n, d) }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const { claimPdsHandleName, holderOfPdsHandle, isOnFotoLogPds, pdsAccountForLabel, pdsHandleClash } = await import(
  "./pds-handles-server"
);

const ME = "did:plc:me";
const OTHER = "did:plc:other";
const resolved = (did: string) => new Response(JSON.stringify({ did }), { headers: { "content-type": "application/json" } });
const notFound = () => new Response(JSON.stringify({ error: "InvalidRequest", message: "Unable to resolve handle" }), { status: 400 });

beforeEach(() => {
  for (const f of [fetchFromPds, postToPds, didForName, memberName, setFotologName, isNameHeld]) f.mockReset();
  memberHandles.clear();
  didForName.mockResolvedValue(null);
  isNameHeld.mockResolvedValue(false);
  memberName.mockResolvedValue({ name: null, primary: false });
  setFotologName.mockResolvedValue({ ok: true, name: "x" });
});

describe("pdsAccountForLabel", () => {
  it("asks pds.foto-log.com to resolve label.foto-log.com", async () => {
    fetchFromPds.mockResolvedValue(resolved(OTHER));
    expect(await pdsAccountForLabel("warren")).toBe(OTHER);
    const url = fetchFromPds.mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe("https://pds.foto-log.com/xrpc/com.atproto.identity.resolveHandle");
    expect(url.searchParams.get("handle")).toBe("warren.foto-log.com");
  });

  it("returns null for handles the PDS doesn't have, and throws when it can't answer", async () => {
    fetchFromPds.mockResolvedValueOnce(notFound());
    expect(await pdsAccountForLabel("nobody")).toBeNull();
    fetchFromPds.mockResolvedValueOnce(new Response("", { status: 502 }));
    await expect(pdsAccountForLabel("warren")).rejects.toThrow();
  });
});

describe("pdsHandleClash", () => {
  it("flags a name.foto-log.com account whose name is another member's Fotolog name", async () => {
    didForName.mockResolvedValue(OTHER);
    expect(await pdsHandleClash(ME, "warren.foto-log.com")).toBe("warren");
  });

  it("flags a name held for a member who deleted their foto-log", async () => {
    isNameHeld.mockResolvedValue(true);
    expect(await pdsHandleClash(ME, "warren.foto-log.com")).toBe("warren");
  });

  it("lets the name's own member, free names, other hosts and hyphenated labels through", async () => {
    didForName.mockResolvedValue(ME);
    expect(await pdsHandleClash(ME, "warren.foto-log.com")).toBeNull();
    didForName.mockResolvedValue(null);
    expect(await pdsHandleClash(ME, "warren.foto-log.com")).toBeNull();
    didForName.mockResolvedValue(OTHER);
    expect(await pdsHandleClash(ME, "warren.bsky.social")).toBeNull();
    expect(await pdsHandleClash(ME, "mary-jane.foto-log.com")).toBeNull();
    expect(await pdsHandleClash(ME, null)).toBeNull();
  });
});

describe("claimPdsHandleName", () => {
  it("gives a name.foto-log.com account the Fotolog name name", async () => {
    await claimPdsHandleName(ME, "warren.foto-log.com");
    expect(setFotologName).toHaveBeenCalledWith(ME, "warren");
  });

  it("leaves members who already have a name, other hosts and hyphenated labels alone", async () => {
    memberName.mockResolvedValue({ name: "cypher", primary: true });
    await claimPdsHandleName(ME, "warren.foto-log.com");
    memberName.mockResolvedValue({ name: null, primary: false });
    await claimPdsHandleName(ME, "warren.bsky.social");
    await claimPdsHandleName(ME, "mary-jane.foto-log.com");
    expect(setFotologName).not.toHaveBeenCalled();
  });
});

describe("holderOfPdsHandle", () => {
  it("falls back to a member last seen with the handle, which covers deactivated accounts", async () => {
    fetchFromPds.mockResolvedValue(notFound());
    expect(await holderOfPdsHandle("warren")).toBeNull();
    memberHandles.set("warren.foto-log.com", OTHER);
    expect(await holderOfPdsHandle("warren")).toBe(OTHER);
  });
});

describe("isOnFotoLogPds", () => {
  it("checks the session's audience", async () => {
    expect(await isOnFotoLogPds({ getTokenInfo: async () => ({ aud: "https://pds.foto-log.com" }) })).toBe(true);
    expect(await isOnFotoLogPds({ getTokenInfo: async () => ({ aud: "https://morel.us-east.host.bsky.network" }) })).toBe(false);
    expect(await isOnFotoLogPds({ getTokenInfo: async () => Promise.reject(new Error("x")) })).toBe(false);
  });
});
