import { describe, expect, it } from "vitest";
import { tidTime } from "@/lib/photo-index-server";

describe("tidTime", () => {
  it("reads a post's time from its record key", () => {
    expect(tidTime("3n2jj6vf6ro2r")?.toISOString().slice(0, 16)).toBe("2026-11-17T16:57");
    expect(tidTime("2222222222222")?.getTime()).toBe(0);
  });

  it("is null for keys that aren't TIDs", () => {
    expect(tidTime("2026-11-17-01")).toBeNull();
    expect(tidTime("self")).toBeNull();
  });
});
