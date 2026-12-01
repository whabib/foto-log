import { beforeEach, describe, expect, it, vi } from "vitest";
import { pdsSignup, signupSettings } from "@/lib/db/schema";

// A small fake database: settings row, sign-ups today, inserts.
let settingsRow: Record<string, unknown> | undefined;
let signupsToday = 0;
const inserted: { table: unknown; values: unknown }[] = [];
const chain = (rows: () => unknown[]) => {
  const q = {
    from: (t: unknown) => ((q as { table?: unknown }).table = t, q),
    where: () => q,
    limit: async () => rows(),
    then: (res: (v: unknown) => unknown) => Promise.resolve(rows()).then(res),
  };
  return q;
};
const fakeDb = {
  select: (shape?: Record<string, unknown>) => {
    const q = chain(() => {
      const table = (q as unknown as { table: unknown }).table;
      if (table === signupSettings) return settingsRow ? [settingsRow] : [];
      if (table === pdsSignup && shape && "n" in shape) return [{ n: signupsToday }];
      return [];
    });
    return q;
  },
  insert: (table: unknown) => ({
    values: (values: unknown) => {
      inserted.push({ table, values });
      return { onConflictDoNothing: async () => {}, onConflictDoUpdate: async () => {} };
    },
  }),
  delete: () => ({ where: async () => {} }),
};
vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb, withLock: (_n: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/config", () => ({ secret: () => "test-secret" }));
vi.mock("@/lib/log", () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
const didForName = vi.fn();
const isNameHeld = vi.fn();
const holderOfPdsHandle = vi.fn();
const postToPds = vi.fn();
vi.mock("@/lib/fotolog-name-server", () => ({ didForName: (n: string) => didForName(n) }));
vi.mock("@/lib/account-delete-server", () => ({ isNameHeld: (n: string) => isNameHeld(n) }));
vi.mock("@/lib/pds-handles-server", () => ({
  FOTO_LOG_PDS_URL: "https://pds.foto-log.com",
  holderOfPdsHandle: (l: string) => holderOfPdsHandle(l),
}));
vi.mock("@/lib/safe-fetch", () => ({ postToPds: (u: URL, b: unknown, h: unknown) => postToPds(u, b, h) }));

const { checkSignupHandle, createPdsAccount } = await import("./signup-server");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** The PDS: createInviteCode gives a code; createAccount answers `account`. */
const pds = (account: () => Response) =>
  postToPds.mockImplementation(async (url: URL) =>
    url.pathname.endsWith("createInviteCode") ? json({ code: "pds-foto-log-com-abcde-fghij" }) : account(),
  );
const input = { label: "newbie", email: "newbie@example.com", password: "correct horse" };

beforeEach(() => {
  settingsRow = undefined;
  signupsToday = 0;
  inserted.length = 0;
  for (const f of [didForName, isNameHeld, holderOfPdsHandle, postToPds]) f.mockReset();
  didForName.mockResolvedValue(null);
  isNameHeld.mockResolvedValue(false);
  holderOfPdsHandle.mockResolvedValue(null);
  process.env.PDS_ADMIN_PASSWORD = "admin-pw";
});

describe("checkSignupHandle", () => {
  it("accepts a free name, with or without .foto-log.com", async () => {
    expect(await checkSignupHandle("Newbie")).toEqual({ ok: true, label: "newbie", handle: "newbie.foto-log.com", name: "newbie" });
    expect(await checkSignupHandle("newbie.foto-log.com")).toMatchObject({ ok: true, label: "newbie" });
    expect(await checkSignupHandle("mary-jane")).toMatchObject({ ok: true, name: null });
  });

  it("refuses bad syntax, reserved words, taken and held names, and existing handles", async () => {
    expect(await checkSignupHandle("a_b")).toMatchObject({ ok: false });
    expect(await checkSignupHandle("pds")).toEqual({ ok: false, message: "That name is reserved." });
    didForName.mockResolvedValueOnce("did:plc:other");
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    isNameHeld.mockResolvedValueOnce(true);
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    holderOfPdsHandle.mockResolvedValueOnce("did:plc:other");
    expect(await checkSignupHandle("newbie")).toEqual({ ok: false, message: "That name is taken." });
    holderOfPdsHandle.mockRejectedValueOnce(new Error("down"));
    expect(await checkSignupHandle("newbie")).toMatchObject({ ok: false });
  });
});

describe("createPdsAccount", () => {
  it("mints a single-use invite with admin auth, creates the account and counts it", async () => {
    pds(() => json({ did: "did:plc:newbie", handle: "newbie.foto-log.com", accessJwt: "x", refreshJwt: "y" }));
    expect(await createPdsAccount(input)).toEqual({ ok: true, handle: "newbie.foto-log.com", did: "did:plc:newbie" });
    const [inviteUrl, inviteBody, inviteHeaders] = postToPds.mock.calls[0];
    expect((inviteUrl as URL).pathname).toBe("/xrpc/com.atproto.server.createInviteCode");
    expect(inviteBody).toEqual({ useCount: 1 });
    expect((inviteHeaders as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("admin:admin-pw").toString("base64")}`);
    const [accountUrl, accountBody, accountHeaders] = postToPds.mock.calls[1];
    expect((accountUrl as URL).pathname).toBe("/xrpc/com.atproto.server.createAccount");
    expect(accountBody).toEqual({ handle: "newbie.foto-log.com", email: input.email, password: input.password, inviteCode: "pds-foto-log-com-abcde-fghij" });
    // The admin password goes only to createInviteCode.
    expect(accountHeaders).toEqual({});
    expect(inserted).toEqual([{ table: pdsSignup, values: { did: "did:plc:newbie", handle: "newbie.foto-log.com" } }]);
  });

  it("stops at the daily cap, or when sign-up is off, before touching the PDS", async () => {
    signupsToday = 20;
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "full" });
    signupsToday = 0;
    settingsRow = { enabled: false, limited: true, dailyCap: 20, extraDay: null, extra: 0 };
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "closed" });
    expect(postToPds).not.toHaveBeenCalled();
  });

  it("goes past 20 with no limit", async () => {
    signupsToday = 500;
    settingsRow = { enabled: true, limited: false, dailyCap: 20, extraDay: null, extra: 0 };
    pds(() => json({ did: "did:plc:newbie" }));
    expect(await createPdsAccount(input)).toMatchObject({ ok: true });
  });

  it("doesn't count a sign-up the PDS refuses, and explains why", async () => {
    pds(() => json({ error: "HandleNotAvailable", message: "Reserved handle" }, 400));
    expect(await createPdsAccount(input)).toEqual({ ok: false, reason: "invalid", errors: { handle: "Reserved handle." } });
    pds(() => json({ error: "InvalidRequest", message: "This email address is not supported, please use a different email." }, 400));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "invalid", errors: { email: expect.any(String) } });
    pds(() => json({ error: "InternalServerError" }, 500));
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "failed" });
    expect(inserted).toEqual([]);
  });

  it("is unavailable without the admin password", async () => {
    delete process.env.PDS_ADMIN_PASSWORD;
    expect(await createPdsAccount(input)).toMatchObject({ ok: false, reason: "unavailable" });
    expect(postToPds).not.toHaveBeenCalled();
  });
});
