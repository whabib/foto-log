import { describe, expect, it } from "vitest";
import { emailFromSession } from "./pds-email";

describe("emailFromSession", () => {
  it("reads the email when the session was granted it", () => {
    expect(emailFromSession({ did: "did:plc:x", handle: "a.bsky.social", email: " Alice@Example.COM ", emailConfirmed: true })).toBe(
      "Alice@example.com",
    );
  });

  it("is null without one, as for sessions from before the permission", () => {
    expect(emailFromSession({ did: "did:plc:x", handle: "a.bsky.social" })).toBeNull();
    expect(emailFromSession(null)).toBeNull();
    expect(emailFromSession({ email: 5 })).toBeNull();
    expect(emailFromSession({ email: "not an address" })).toBeNull();
  });
});
