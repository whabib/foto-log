import { describe, expect, it } from "vitest";
import { isWelcomeVisit, nextAfterSave, WELCOME_NEXT_PATH, WELCOME_SETTINGS_PATH } from "./welcome";

describe("first-sign-up path", () => {
  it("sends /welcome to Settings with the welcome flag", () => {
    expect(WELCOME_SETTINGS_PATH).toBe("/settings?welcome=1");
    expect(isWelcomeVisit("1")).toBe(true);
  });

  it("treats other visits to Settings as ordinary", () => {
    expect(isWelcomeVisit(undefined)).toBe(false);
    expect(isWelcomeVisit("0")).toBe(false);
    expect(isWelcomeVisit(["1", "1"])).toBe(false);
  });

  it("goes on to the post page after saving only when the form came from /welcome", () => {
    expect(nextAfterSave(WELCOME_NEXT_PATH)).toBe("/post");
    expect(nextAfterSave(null)).toBeNull();
    expect(nextAfterSave("")).toBeNull();
    // Nothing else, so the field can't be used to send people elsewhere.
    expect(nextAfterSave("https://evil.example/")).toBeNull();
    expect(nextAfterSave("/settings")).toBeNull();
  });
});
