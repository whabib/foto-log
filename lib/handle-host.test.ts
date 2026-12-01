import { describe, expect, it } from "vitest";
import { handleKind } from "./handle-host";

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
