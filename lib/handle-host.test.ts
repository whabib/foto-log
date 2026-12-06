import { describe, expect, it } from "vitest";
import { handleKind, isFotoLogPds } from "./handle-host";

describe("handleKind", () => {
  it("names the host the account lives on", () => {
    expect(handleKind("https://pds.foto-log.com")).toBe("foto-log handle");
    expect(handleKind(new URL("https://morel.us-east.host.bsky.network"))).toBe("Bluesky handle");
    expect(handleKind("https://bsky.social")).toBe("Bluesky handle");
    expect(handleKind("https://blacksky.app")).toBe("handle");
    expect(handleKind(null)).toBe("handle");
    expect(handleKind("not a url")).toBe("handle");
  });
});

describe("isFotoLogPds", () => {
  it("is true only for pds.foto-log.com", () => {
    expect(isFotoLogPds("https://pds.foto-log.com")).toBe(true);
    expect(isFotoLogPds(new URL("https://PDS.foto-log.com/"))).toBe(true);
    expect(isFotoLogPds("https://bsky.social")).toBe(false);
    expect(isFotoLogPds("https://foto-log.com")).toBe(false);
    expect(isFotoLogPds(null)).toBe(false);
  });
});
