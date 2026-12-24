import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ getPool: async () => ({ query }) }));

const { canServeBlobsOf, forgetBlobAccess } = await import("./blob-proxy-server");

describe("canServeBlobsOf", () => {
  beforeEach(() => query.mockReset());

  it("asks the database once, checking membership, bans, moderation and deletions", async () => {
    query.mockResolvedValue({ rows: [{ ok: true }] });
    expect(await canServeBlobsOf("did:plc:one")).toBe(true);
    const sql = String(query.mock.calls[0][0]);
    for (const table of ["member", "photo_index", "member_settings", "hidden_member", "closed_member"]) {
      expect(sql).toContain(`FROM ${table} WHERE did = $1`);
    }
    expect(query.mock.calls[0][1]).toEqual(["did:plc:one"]);
  });

  it("doesn't serve accounts the query turns down", async () => {
    query.mockResolvedValue({ rows: [{ ok: false }] });
    expect(await canServeBlobsOf("did:plc:two")).toBe(false);
  });

  it("shares a lookup between concurrent requests and reuses the answer", async () => {
    query.mockResolvedValue({ rows: [{ ok: true }] });
    const answers = await Promise.all([canServeBlobsOf("did:plc:three"), canServeBlobsOf("did:plc:three")]);
    expect(answers).toEqual([true, true]);
    expect(await canServeBlobsOf("did:plc:three")).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("asks again after the answer is forgotten (a ban, a deleted foto-log)", async () => {
    query.mockResolvedValueOnce({ rows: [{ ok: true }] }).mockResolvedValueOnce({ rows: [{ ok: false }] });
    expect(await canServeBlobsOf("did:plc:four")).toBe(true);
    forgetBlobAccess("did:plc:four");
    expect(await canServeBlobsOf("did:plc:four")).toBe(false);
  });

  it("doesn't keep a failed lookup", async () => {
    query.mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce({ rows: [{ ok: true }] });
    await expect(canServeBlobsOf("did:plc:five")).rejects.toThrow("db down");
    expect(await canServeBlobsOf("did:plc:five")).toBe(true);
  });
});
