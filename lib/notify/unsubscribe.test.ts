import { describe, expect, it } from "vitest";
import { readUnsubscribeToken, unsubscribeToken } from "./unsubscribe";

describe("unsubscribe tokens", () => {
  const target = { did: "did:plc:abc", channel: "email", event: "friend_photo" } as const;

  it("round-trip", () => {
    expect(readUnsubscribeToken("key", unsubscribeToken("key", target))).toEqual(target);
  });

  it("are URL-safe", () => {
    expect(unsubscribeToken("key", { ...target, did: "did:web:example.com" })).toMatch(/^[A-Za-z0-9_.-]+$/);
  });

  it("refuse another key, a changed payload, or junk", () => {
    const token = unsubscribeToken("key", target);
    expect(readUnsubscribeToken("other", token)).toBeNull();
    const other = unsubscribeToken("key", { ...target, did: "did:plc:xyz" });
    expect(readUnsubscribeToken("key", `${other.split(".")[0]}.${token.split(".")[1]}`)).toBeNull();
    expect(readUnsubscribeToken("key", "nope")).toBeNull();
    expect(readUnsubscribeToken("key", "")).toBeNull();
  });
});
