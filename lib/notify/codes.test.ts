import { describe, expect, it } from "vitest";
import { CODES_PER_HOUR, codeMatches, codeWait, hashCode, newCode, nextWindow, normalizeCode, waitMessage } from "./codes";

describe("codes", () => {
  it("are six digits", () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^\d{6}$/);
  });

  it("forgive spaces and hyphens when typed", () => {
    expect(normalizeCode(" 123 456 ")).toBe("123456");
    expect(normalizeCode("123-456")).toBe("123456");
    expect(normalizeCode("12345")).toBeNull();
    expect(normalizeCode("abcdef")).toBeNull();
  });

  it("match only the code and channel they were made for", () => {
    const stored = hashCode("k", "did:plc:a:sms:+12125551234", "123456");
    expect(codeMatches("k", "did:plc:a:sms:+12125551234", "123456", stored)).toBe(true);
    expect(codeMatches("k", "did:plc:a:sms:+12125551234", "123457", stored)).toBe(false);
    expect(codeMatches("k", "did:plc:b:sms:+12125551234", "123456", stored)).toBe(false);
    expect(codeMatches("other", "did:plc:a:sms:+12125551234", "123456", stored)).toBe(false);
  });
});

describe("codeWait", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  const ago = (s: number) => new Date(now.getTime() - s * 1000);

  it("lets the first code go", () => {
    expect(codeWait({ sentAt: null, windowStart: null, inWindow: 0 }, now)).toBe(0);
  });

  it("spaces codes a minute apart", () => {
    expect(codeWait({ sentAt: ago(15), windowStart: ago(15), inWindow: 1 }, now)).toBe(45);
    expect(codeWait({ sentAt: ago(60), windowStart: ago(60), inWindow: 1 }, now)).toBe(0);
  });

  it("caps codes per hour", () => {
    expect(codeWait({ sentAt: ago(120), windowStart: ago(600), inWindow: CODES_PER_HOUR }, now)).toBe(3000);
    expect(codeWait({ sentAt: ago(120), windowStart: ago(3600), inWindow: CODES_PER_HOUR }, now)).toBe(0);
  });

  it("starts a new window after an hour", () => {
    expect(nextWindow({ sentAt: ago(10), windowStart: ago(100), inWindow: 2 }, now)).toEqual({ windowStart: ago(100), inWindow: 3 });
    expect(nextWindow({ sentAt: ago(10), windowStart: ago(3600), inWindow: 5 }, now)).toEqual({ windowStart: now, inWindow: 1 });
  });

  it("words the wait", () => {
    expect(waitMessage(1)).toBe("Please wait 1 second before sending another code.");
    expect(waitMessage(3000)).toContain("50 minutes");
  });
});
