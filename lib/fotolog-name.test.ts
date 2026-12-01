import { describe, expect, it } from "vitest";
import { looksLikeName, nameProblem, normalizeName, handleLabelForName, handleLabelProblem, nameForHandleLabel, pdsHandleLabel } from "./fotolog-name";

describe("normalizeName", () => {
  it("trims, drops a leading @ and lowercases", () => {
    expect(normalizeName("  @Cypher ")).toBe("cypher");
    expect(normalizeName("CYPHER")).toBe("cypher");
  });
});

describe("nameProblem", () => {
  it("accepts letters, digits and underscores", () => {
    expect(nameProblem("warren")).toBeNull();
    expect(nameProblem("w_k_2026")).toBeNull();
    expect(nameProblem("2fast")).toBeNull();
    expect(nameProblem("a".repeat(32))).toBeNull();
  });
  it("rejects bad lengths", () => {
    expect(nameProblem("ab")).toMatch(/3 to 32/);
    expect(nameProblem("a".repeat(33))).toMatch(/3 to 32/);
  });
  it("rejects a leading underscore", () => {
    expect(nameProblem("_warren")).toMatch(/underscore/);
  });
  it("rejects dots, hyphens and other characters", () => {
    expect(nameProblem("warren.nyc")).toMatch(/letters, numbers/);
    expect(nameProblem("war-ren")).toMatch(/letters, numbers/);
    expect(nameProblem("wärren")).toMatch(/letters, numbers/);
  });
  it("rejects reserved names, with or without underscores", () => {
    expect(nameProblem("settings")).toMatch(/reserved/);
    expect(nameProblem("foto_log")).toMatch(/reserved/);
    expect(nameProblem("fo_to_log")).toMatch(/reserved/);
  });
});

describe("looksLikeName", () => {
  it("is false for handles and DIDs", () => {
    expect(looksLikeName("alice.bsky.social")).toBe(false);
    expect(looksLikeName("did:plc:abc")).toBe(false);
    expect(looksLikeName("alice")).toBe(true);
  });
});

describe("pds.foto-log.com handles and Fotolog names", () => {
  it("reads the label of a name.foto-log.com handle", () => {
    expect(pdsHandleLabel("warren.foto-log.com")).toBe("warren");
    expect(pdsHandleLabel("Warren.Foto-Log.com")).toBe("warren");
    expect(pdsHandleLabel("a.b.foto-log.com")).toBeNull();
    expect(pdsHandleLabel("warren.bsky.social")).toBeNull();
    expect(pdsHandleLabel("foto-log.com")).toBeNull();
    expect(pdsHandleLabel(null)).toBeNull();
  });

  it("checks handle labels: letters, digits and hyphens, 3 to 18", () => {
    expect(handleLabelProblem("warren")).toBeNull();
    expect(handleLabelProblem("mary-jane")).toBeNull();
    expect(handleLabelProblem("ab")).not.toBeNull();
    expect(handleLabelProblem("a".repeat(19))).not.toBeNull();
    expect(handleLabelProblem("-warren")).not.toBeNull();
    expect(handleLabelProblem("warren-")).not.toBeNull();
    expect(handleLabelProblem("war_ren")).not.toBeNull();
  });

  it("reserves foto-log's own words and the PDS's host names, with or without hyphens", () => {
    for (const word of ["pds", "mail", "smtp", "status", "cdn", "static", "www", "api", "admin", "abuse", "acme"]) {
      expect(handleLabelProblem(word)).toBe("That name is reserved.");
      expect(nameProblem(word)).toBe("That name is reserved.");
    }
    expect(handleLabelProblem("no-reply")).toBe("That name is reserved.");
    expect(nameProblem("no_reply")).toBe("That name is reserved.");
    expect(handleLabelProblem("sign-up")).toBe("That name is reserved.");
  });

  it("gives a handle label its Fotolog name only when it's a valid name", () => {
    expect(nameForHandleLabel("warren")).toBe("warren");
    expect(nameForHandleLabel("mary-jane")).toBeNull();
  });

  it("compares names with handle labels exactly", () => {
    expect(handleLabelForName("warren")).toBe("warren");
    // Underscores and names over 18 characters can't be handle labels.
    expect(handleLabelForName("mary_jane")).toBeNull();
    expect(handleLabelForName("a".repeat(19))).toBeNull();
  });
});
