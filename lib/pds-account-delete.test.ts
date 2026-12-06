import { describe, expect, it } from "vitest";
import { asPdsDeleteFailure, pdsDeleteFailure, pdsDeleteFailureMessage, PDS_DELETE_FAILURES } from "./pds-account-delete";

describe("pdsDeleteFailure", () => {
  it("reads the PDS's error names", () => {
    expect(pdsDeleteFailure({ status: 401, error: "AuthFactorTokenRequired" })).toBe("two-factor");
    expect(pdsDeleteFailure({ status: 400, error: "ExpiredToken" })).toBe("expired");
    expect(pdsDeleteFailure({ status: 400, error: "InvalidToken" })).toBe("code");
  });
  it("takes a 401 as a wrong password", () => {
    expect(pdsDeleteFailure({ status: 401, error: "AuthenticationRequired" })).toBe("password");
    expect(pdsDeleteFailure({ status: 401, error: "AuthRequired" })).toBe("password");
  });
  it("takes 429 as too many tries, and anything else as other", () => {
    expect(pdsDeleteFailure({ status: 429, error: "RateLimitExceeded" })).toBe("busy");
    expect(pdsDeleteFailure({ status: 500, error: null })).toBe("other");
    expect(pdsDeleteFailure({ status: 400, error: "AccountTakedown" })).toBe("other");
  });
});

describe("asPdsDeleteFailure", () => {
  it("takes only known failures", () => {
    expect(asPdsDeleteFailure("code")).toBe("code");
    expect(asPdsDeleteFailure("<script>")).toBeNull();
    expect(asPdsDeleteFailure(["code"])).toBeNull();
    expect(asPdsDeleteFailure(undefined)).toBeNull();
  });
  it("has a message for each", () => {
    for (const f of PDS_DELETE_FAILURES) expect(pdsDeleteFailureMessage(f)).not.toBe("");
  });
});
