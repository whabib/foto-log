import { beforeEach, describe, expect, it, vi } from "vitest";
import { bannedMember, closedMember, member, memberSettings, photoIndex } from "@/lib/db/schema";

// A fake database: each table has the DIDs that have a row in it.
const rows = new Map<unknown, string[]>();
const fakeDb = {
  select: () => ({
    from: (table: unknown) => ({
      where: () => ({ limit: async () => (rows.get(table) ?? []).map((did) => ({ did })) }),
    }),
  }),
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb }));

const { canServeBlobsOf } = await import("./blob-proxy-server");
const DID = "did:plc:abc";

describe("canServeBlobsOf", () => {
  beforeEach(() => rows.clear());

  it("serves members, members with indexed photos, and members with page settings", async () => {
    rows.set(member, [DID]);
    expect(await canServeBlobsOf(DID)).toBe(true);
    rows.clear();
    rows.set(photoIndex, [DID]);
    expect(await canServeBlobsOf(DID)).toBe(true);
    rows.clear();
    rows.set(memberSettings, [DID]);
    expect(await canServeBlobsOf(DID)).toBe(true);
  });

  it("doesn't serve accounts foto-log doesn't know", async () => {
    expect(await canServeBlobsOf(DID)).toBe(false);
  });

  it("doesn't serve banned members or members who deleted their foto-log", async () => {
    rows.set(member, [DID]);
    rows.set(photoIndex, [DID]);
    rows.set(bannedMember, [DID]);
    expect(await canServeBlobsOf(DID)).toBe(false);
    rows.delete(bannedMember);
    rows.set(closedMember, [DID]);
    expect(await canServeBlobsOf(DID)).toBe(false);
  });
});
