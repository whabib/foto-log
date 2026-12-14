import { describe, expect, it } from "vitest";
import { codeMatches, codeWait, hashCode, newCode, normalizeCode, waitMessage } from "./codes";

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
  const none = { channelSends: [], addressSends: [] };

  it("lets the first code go", () => {
    expect(codeWait(none, now)).toBe(0);
  });

  it("spaces codes a minute apart, per channel and per address", () => {
    expect(codeWait({ ...none, channelSends: [ago(15)] }, now)).toBe(45);
    expect(codeWait({ ...none, addressSends: [ago(50)] }, now)).toBe(10);
    expect(codeWait({ channelSends: [ago(60)], addressSends: [ago(61)] }, now)).toBe(0);
  });

  it("caps codes per hour", () => {
    const five = [ago(600), ago(500), ago(400), ago(300), ago(120)];
    expect(codeWait({ ...none, channelSends: five }, now)).toBe(3000);
    expect(codeWait({ ...none, addressSends: [...five].reverse() }, now)).toBe(3000);
    expect(codeWait({ ...none, channelSends: [ago(3600), ...five.slice(1)] }, now)).toBe(0);
  });

  it("counts only the last five against the hour", () => {
    const six = [ago(3000), ago(900), ago(800), ago(700), ago(600), ago(120)];
    expect(codeWait({ ...none, channelSends: six }, now)).toBe(2700);
  });

  it("words the wait", () => {
    expect(waitMessage(1)).toBe("Please wait 1 second before sending another code.");
    expect(waitMessage(3000)).toContain("50 minutes");
  });
});
