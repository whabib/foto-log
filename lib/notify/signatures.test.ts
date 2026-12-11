import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { smsKeyword, twilioSignature, validSvixSignature, validTwilioSignature } from "./signatures";

describe("Twilio signatures", () => {
  // Built the documented way (https://www.twilio.com/docs/usage/security#validating-requests):
  // the URL, then each parameter's name and value in name order, HMAC-SHA1 with the auth token.
  const url = "https://example.com/myapp.php?foo=1&bar=2";
  const params: [string, string][] = [
    ["CallSid", "CA1234567890ABCDE"],
    ["Caller", "+12349013030"],
    ["Digits", "1234"],
    ["From", "+12349013030"],
    ["To", "+18005551212"],
  ];

  const expected = createHmac("sha1", "12345")
    .update(`${url}CallSidCA1234567890ABCDECaller+12349013030Digits1234From+12349013030To+18005551212`)
    .digest("base64");

  it("signs the URL and sorted parameters", () => {
    expect(twilioSignature("12345", url, params)).toBe(expected);
  });

  it("sorts parameters by name", () => {
    expect(twilioSignature("12345", url, [...params].reverse())).toBe(expected);
  });

  it("rejects a wrong or missing header", () => {
    expect(validTwilioSignature("12345", url, params, expected)).toBe(true);
    expect(validTwilioSignature("12345", url, params, "AAAA")).toBe(false);
    expect(validTwilioSignature("12345", url, params, null)).toBe(false);
    expect(validTwilioSignature("12345", `${url}&x=1`, params, expected)).toBe(false);
  });
});

describe("Svix (Resend) signatures", () => {
  const key = Buffer.from("resend-test-secret-0123456789");
  const secret = `whsec_${key.toString("base64")}`;
  const body = '{"type":"email.bounced","data":{"to":["a@example.com"]}}';
  const now = 1_765_000_000_000;
  const timestamp = String(now / 1000);
  const sig = createHmac("sha256", key).update(`msg_1.${timestamp}.${body}`).digest("base64");

  it("accepts a good signature among others", () => {
    expect(validSvixSignature(secret, { id: "msg_1", timestamp, signature: `v1,bogus v1,${sig}` }, body, now)).toBe(true);
  });

  it("rejects a changed body, an old timestamp or missing headers", () => {
    expect(validSvixSignature(secret, { id: "msg_1", timestamp, signature: `v1,${sig}` }, `${body} `, now)).toBe(false);
    expect(validSvixSignature(secret, { id: "msg_1", timestamp, signature: `v1,${sig}` }, body, now + 600_000)).toBe(false);
    expect(validSvixSignature(secret, { id: null, timestamp, signature: `v1,${sig}` }, body, now)).toBe(false);
    expect(validSvixSignature(secret, { id: "msg_1", timestamp, signature: `v2,${sig}` }, body, now)).toBe(false);
  });
});

describe("smsKeyword", () => {
  it("reads opt-out and opt-in words", () => {
    expect(smsKeyword(" stop ")).toBe("stop");
    expect(smsKeyword("UNSUBSCRIBE")).toBe("stop");
    expect(smsKeyword("Start")).toBe("start");
    expect(smsKeyword("help")).toBe("help");
    expect(smsKeyword("stop it please")).toBeNull();
  });
});
