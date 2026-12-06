import { describe, expect, it } from "vitest";
import {
  applySignupChange,
  capFor,
  DEFAULT_SETTINGS,
  emailError,
  normalizeConfirmationCode,
  resendWait,
  signupDay,
  signupDayStart,
  signupGate,
  signupInputErrors,
  unconfirmedDeadline,
} from "./signup";

describe("sign-up day (New York)", () => {
  it("runs midnight to midnight Eastern", () => {
    // 03:30 UTC on Dec 1 is 22:30 on Nov 30 in New York (EST, UTC-5).
    expect(signupDay(new Date("2026-12-01T03:30:00Z"))).toBe("2026-11-30");
    expect(signupDayStart(new Date("2026-12-01T03:30:00Z")).toISOString()).toBe("2026-11-30T05:00:00.000Z");
    expect(signupDay(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12-01");
    // Summer: EDT, UTC-4.
    expect(signupDayStart(new Date("2026-07-04T12:00:00Z")).toISOString()).toBe("2026-07-04T04:00:00.000Z");
  });

  it("handles DST change days", () => {
    // 2026-03-08: clocks go forward at 2am; midnight was still EST.
    expect(signupDayStart(new Date("2026-03-08T20:00:00Z")).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    // 2026-11-01: clocks go back at 2am; midnight was still EDT.
    expect(signupDayStart(new Date("2026-11-01T20:00:00Z")).toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });
});

describe("cap and gate", () => {
  const day = "2026-12-01";
  it("defaults to on, 20 a day", () => {
    expect(capFor(DEFAULT_SETTINGS, day)).toBe(20);
    expect(signupGate(DEFAULT_SETTINGS, day, 19)).toEqual({ open: true });
    expect(signupGate(DEFAULT_SETTINGS, day, 20)).toEqual({ open: false, reason: "full" });
  });

  it("adds 20 for today only, each time", () => {
    const once = applySignupChange(DEFAULT_SETTINGS, "add-extra", day);
    const twice = applySignupChange(once, "add-extra", day);
    expect(capFor(once, day)).toBe(40);
    expect(capFor(twice, day)).toBe(60);
    expect(capFor(twice, "2026-12-02")).toBe(20);
    // A new day's extra starts from zero.
    expect(capFor(applySignupChange(twice, "add-extra", "2026-12-02"), "2026-12-02")).toBe(40);
  });

  it("can remove and restore the limit, and turn sign-up off and on", () => {
    const unlimited = applySignupChange(DEFAULT_SETTINGS, "unlimit", day);
    expect(capFor(unlimited, day)).toBeNull();
    expect(signupGate(unlimited, day, 1000)).toEqual({ open: true });
    expect(capFor(applySignupChange(unlimited, "limit", day), day)).toBe(20);
    const off = applySignupChange(DEFAULT_SETTINGS, "disable", day);
    expect(signupGate(off, day, 0)).toEqual({ open: false, reason: "closed" });
    expect(signupGate(applySignupChange(off, "enable", day), day, 0)).toEqual({ open: true });
  });
});

describe("signupInputErrors", () => {
  it("accepts a valid email and matching passwords", () => {
    expect(signupInputErrors("a@example.com", "correct horse", "correct horse")).toEqual({});
  });
  it("flags bad emails, short passwords and mismatches", () => {
    expect(signupInputErrors("nope", "correct horse", "correct horse").email).toBeDefined();
    expect(signupInputErrors("a@example.com", "short", "short").password).toBeDefined();
    expect(signupInputErrors("a@example.com", "correct horse", "correct hors").confirm).toBeDefined();
  });
});

describe("email confirmation", () => {
  it("forgives case, spaces and a missing hyphen in the code", () => {
    expect(normalizeConfirmationCode("abcde-12345")).toBe("ABCDE-12345");
    expect(normalizeConfirmationCode(" ABCDE 12345 ")).toBe("ABCDE-12345");
    expect(normalizeConfirmationCode("abcde12345")).toBe("ABCDE-12345");
    expect(normalizeConfirmationCode("abcd-1234")).toBeNull();
    expect(normalizeConfirmationCode("abcde-1234!")).toBeNull();
  });

  it("allows a new code a minute after the last", () => {
    const sent = new Date("2026-12-06T19:00:00Z");
    expect(resendWait(null)).toBe(0);
    expect(resendWait(sent, new Date("2026-12-06T19:00:20Z"))).toBe(40);
    expect(resendWait(sent, new Date("2026-12-06T19:01:00Z"))).toBe(0);
  });

  it("gives an unconfirmed account a week", () => {
    expect(unconfirmedDeadline(new Date("2026-12-06T19:00:00Z")).toISOString()).toBe("2026-12-13T19:00:00.000Z");
  });

  it("checks a changed address like the sign-up form", () => {
    expect(emailError("maria@example.com")).toBeNull();
    expect(emailError("maria@")).toBe("Enter a valid email address.");
  });
});
