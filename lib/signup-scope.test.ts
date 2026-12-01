import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

describe("the sign-up cap's scope", () => {
  it("isn't consulted when anyone signs in, so Bluesky and other-PDS members are never capped", () => {
    // Sign-in, the OAuth callback (first sign-in included) and the sign-in action.
    for (const path of ["app/oauth/callback/route.ts", "app/login/actions.ts", "lib/auth.ts"]) {
      expect(source(path), path).not.toMatch(/signup-server|signupStatus|signupGate|signup_settings/);
    }
  });
});
