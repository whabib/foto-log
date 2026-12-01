import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchFromPds = vi.fn();
const didForName = vi.fn();
const memberName = vi.fn();
const setFotologName = vi.fn();
const isNameHeld = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({ fetchFromPds: (url: URL) => fetchFromPds(url) }));
vi.mock("@/lib/fotolog-name-server", () => ({
  didForName: (n: string) => didForName(n),
  memberName: (d: string) => memberName(d),
  setFotologName: (d: string, n: string) => setFotologName(d, n),
}));
vi.mock("@/lib/account-delete-server", () => ({ isNameHeld: (n: string, d?: string) => isNameHeld(n, d) }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const { claimPdsHandleName, pdsAccountForLabel, pdsHandleClash } = await import("./pds-handles-server");
const { checkInviteHandle } = await import("./pds-invite-server");

const ME = "did:plc:me";
const OTHER = "did:plc:other";
const resolved = (did: string) => new Response(JSON.stringify({ did }), { headers: { "content-type": "application/json" } });
const notFound = () => new Response(JSON.stringify({ error: "InvalidRequest", message: "Unable to resolve handle" }), { status: 400 });

beforeEach(() => {
  for (const f of [fetchFromPds, didForName, memberName, setFotologName, isNameHeld]) f.mockReset();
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

describe("checkInviteHandle", () => {
  it("says OK for a free, valid name and gives the command", async () => {
    fetchFromPds.mockResolvedValue(notFound());
    const r = await checkInviteHandle("Warren.foto-log.com");
    expect(r).toMatchObject({ ok: true, handle: "warren.foto-log.com", name: "warren" });
    if (r.ok) expect(r.command).toContain("pdsadmin create-invite-code");
    expect(await checkInviteHandle("mary-jane")).toMatchObject({ ok: true, name: null });
  });

  it("refuses bad, reserved, taken and held names", async () => {
    fetchFromPds.mockResolvedValue(notFound());
    expect(await checkInviteHandle("a_b")).toMatchObject({ ok: false });
    expect(await checkInviteHandle("pds")).toEqual({ ok: false, message: "That name is reserved." });
    didForName.mockResolvedValueOnce(OTHER);
    expect(await checkInviteHandle("warren")).toMatchObject({ ok: false });
    isNameHeld.mockResolvedValueOnce(true);
    expect(await checkInviteHandle("warren")).toMatchObject({ ok: false });
    fetchFromPds.mockResolvedValueOnce(resolved(OTHER));
    expect(await checkInviteHandle("warren")).toEqual({ ok: false, message: "warren.foto-log.com already exists." });
    fetchFromPds.mockRejectedValueOnce(new Error("down"));
    expect(await checkInviteHandle("warren")).toMatchObject({ ok: false });
  });
});
