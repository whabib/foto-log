import { describe, expect, it } from "vitest";
import { appViewUrl } from "./appview";

describe("appViewUrl", () => {
  it("defaults to Bluesky's public AppView", () => {
    expect(appViewUrl(undefined)).toBe("https://public.api.bsky.app");
    expect(appViewUrl("")).toBe("https://public.api.bsky.app");
    expect(appViewUrl("not a url")).toBe("https://public.api.bsky.app");
    expect(appViewUrl("ftp://appview.example")).toBe("https://public.api.bsky.app");
  });

  it("uses APPVIEW_URL's origin when it's set", () => {
    expect(appViewUrl("https://api.blacksky.community/")).toBe("https://api.blacksky.community");
    expect(appViewUrl(" https://appview.example.com:8443 ")).toBe("https://appview.example.com:8443");
  });
});
