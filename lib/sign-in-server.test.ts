import { beforeEach, describe, expect, it, vi } from "vitest";

const didForName = vi.fn();
vi.mock("@/lib/fotolog-name-server", () => ({ didForName: (n: string) => didForName(n) }));

const { signInTarget } = await import("./sign-in-server");

describe("signInTarget", () => {
  beforeEach(() => {
    didForName.mockReset();
    didForName.mockImplementation(async (n: string) => (n === "fotologcto" ? "did:plc:abc123" : null));
  });

  it("signs a Fotolog name in as the member who has it, ignoring case and a leading @", async () => {
    expect(await signInTarget("fotologcto")).toBe("did:plc:abc123");
    expect(await signInTarget("  @FotologCTO ")).toBe("did:plc:abc123");
    expect(didForName).toHaveBeenCalledWith("fotologcto");
  });

  it("rejects a one-word name nobody has", async () => {
    expect(await signInTarget("nobodyhere")).toBeNull();
  });

  it("passes handles through lowercased, without looking up names", async () => {
    expect(await signInTarget("@Warren.Bsky.Social")).toBe("warren.bsky.social");
    expect(await signInTarget("fotologcto.foto-log.com")).toBe("fotologcto.foto-log.com");
    expect(didForName).not.toHaveBeenCalled();
  });

  it("keeps a DID's case", async () => {
    expect(await signInTarget("did:web:Example.com")).toBe("did:web:Example.com");
  });

  it("returns an empty string for a blank entry", async () => {
    expect(await signInTarget("   ")).toBe("");
  });

  it("rejects things that are neither handles, DIDs nor names", async () => {
    expect(await signInTarget("not a handle")).toBeNull();
    expect(await signInTarget("x")).toBeNull();
    expect(didForName).not.toHaveBeenCalled();
  });
});
