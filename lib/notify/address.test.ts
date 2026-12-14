import { describe, expect, it } from "vitest";
import { formatUsPhone, maskEmail, normalizeEmail, normalizeUsPhone } from "./address";

describe("normalizeUsPhone", () => {
  it("takes the usual ways of writing a US number", () => {
    for (const typed of ["(212) 555-1234", "212-555-1234", "212.555.1234", "2125551234", "1 212 555 1234", "+1 (212) 555-1234", " +12125551234 "]) {
      expect(normalizeUsPhone(typed)).toBe("+12125551234");
    }
  });

  it("refuses numbers outside the US and malformed ones", () => {
    for (const typed of ["+44 20 7946 0958", "555-1234", "212555123", "21255512345", "(012) 555-1234", "(212) 155-1234", "(911) 555-1234", "1-800-FLOWERS", ""]) {
      expect(normalizeUsPhone(typed)).toBeNull();
    }
  });

  it("takes US territories", () => {
    expect(normalizeUsPhone("(787) 555-1234")).toBe("+17875551234");
    expect(normalizeUsPhone("(671) 555-1234")).toBe("+16715551234");
  });

  it("refuses other +1 countries and non-geographic codes", () => {
    for (const typed of ["+1 416 555 1234", "(604) 555-1234", "+18765551234", "(809) 555-1234", "(800) 555-1234", "(888) 555-1234", "(900) 555-1234", "(500) 555-1234"]) {
      expect(normalizeUsPhone(typed)).toBeNull();
    }
  });

  it("formats for display", () => {
    expect(formatUsPhone("+12125551234")).toBe("(212) 555-1234");
    expect(formatUsPhone("weird")).toBe("weird");
  });
});

describe("normalizeEmail", () => {
  it("trims and lowercases the domain only", () => {
    expect(normalizeEmail("  Warren@Example.COM ")).toBe("Warren@example.com");
  });

  it("refuses things that aren't addresses", () => {
    for (const typed of ["", "warren", "@example.com", "warren@", "warren@localhost", "war ren@example.com", "a@b.c", `${"a".repeat(65)}@example.com`]) {
      expect(normalizeEmail(typed)).toBeNull();
    }
  });

  it("masks for logs", () => {
    expect(maskEmail("warren@example.com")).toBe("w***@example.com");
  });
});
