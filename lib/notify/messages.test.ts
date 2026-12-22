import { describe, expect, it } from "vitest";
import { codeEmail, codeSms, cut, formatEmail, formatSms, headline } from "./messages";

const url = "https://foto-log.com/@alice/2026-12-11";
const links = { siteUrl: "https://foto-log.com", settingsUrl: "https://foto-log.com/settings/notifications", unsubscribeUrl: "https://foto-log.com/unsubscribe?t=x" };

describe("headline", () => {
  it("says what happened", () => {
    expect(headline({ type: "friend_photo", actorName: "alice", photoUrl: url })).toBe("Your friend alice uploaded a photo");
    expect(headline({ type: "group_photo", actorName: "bob", groupName: "cats", photoUrl: url })).toBe("bob posted a photo to cats");
    expect(headline({ type: "photo_comment", actorName: "carol", photoUrl: url, text: "hi" })).toBe("carol commented on your photo");
    expect(headline({ type: "comment_reply", actorName: "dave", photoUrl: url, text: "hi" })).toBe("dave replied to your comment");
  });
});

describe("formatSms", () => {
  it("names the brand and links the photo", () => {
    expect(formatSms({ type: "friend_photo", actorName: "alice", photoUrl: url })).toBe(`Foto-log: Your friend alice uploaded a photo ${url}`);
  });

  it("quotes the comment, cut to fit", () => {
    const sms = formatSms({ type: "photo_comment", actorName: "carol", photoUrl: url, text: "x".repeat(500) });
    expect(sms.startsWith('Foto-log: carol commented on your photo: "xxx')).toBe(true);
    expect(sms.endsWith(`…" ${url}`)).toBe(true);
    expect(sms.length).toBeLessThan(220);
  });

  it("quotes a reply the same way", () => {
    expect(formatSms({ type: "comment_reply", actorName: "dave", photoUrl: url, text: "Thanks!" })).toBe(
      `Foto-log: dave replied to your comment: "Thanks!" ${url}`,
    );
  });

  it("the code text says how to opt out", () => {
    expect(codeSms("123456")).toMatch(/123456.*HELP.*STOP/);
  });
});

describe("cut", () => {
  it("keeps short text and collapses whitespace", () => {
    expect(cut("  a\n\nb  ", 10)).toBe("a b");
  });

  it("doesn't split an emoji", () => {
    expect(cut("😀😀😀😀", 3)).toBe("😀😀…");
  });
});

describe("formatEmail", () => {
  it("escapes the comment and names in HTML", () => {
    const m = formatEmail({ type: "photo_comment", actorName: "<b>eve</b>", photoUrl: url, text: '<script>alert("x")</script>' }, links);
    expect(m.subject).toBe("<b>eve</b> commented on your photo");
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("&lt;b&gt;eve&lt;/b&gt;");
    expect(m.text).toContain('"<script>alert("x")</script>"');
  });

  it("includes the reply text in a reply email", () => {
    const m = formatEmail({ type: "comment_reply", actorName: "dave", photoUrl: url, text: "Thanks <3" }, links);
    expect(m.subject).toBe("dave replied to your comment");
    expect(m.text).toContain('"Thanks <3"');
    expect(m.html).toContain("Thanks &lt;3");
    expect(m.html).toContain(url);
  });

  it("has the photo link and both footer links", () => {
    const m = formatEmail({ type: "friend_photo", actorName: "alice", photoUrl: url }, links);
    for (const body of [m.text, m.html]) {
      expect(body).toContain(url);
      expect(body).toContain(links.settingsUrl);
      expect(body).toContain(links.unsubscribeUrl);
    }
  });

  it("starts with the logo linked to the home page, and the headline isn't bold", () => {
    const m = formatEmail({ type: "friend_photo", actorName: "alice", photoUrl: url }, links);
    expect(m.html).toContain('<a href="https://foto-log.com/"');
    expect(m.html).toContain('src="https://foto-log.com/email-logo.png"');
    expect(m.html).toContain('alt="Foto-log"');
    expect(m.html).toContain("<p>Your friend alice uploaded a photo.</p>");
    expect(m.html).not.toContain("<strong>");
  });
});

describe("codeEmail", () => {
  it("has the logo header too", () => {
    const m = codeEmail("123456", "https://foto-log.com");
    expect(m.html).toContain('src="https://foto-log.com/email-logo.png"');
    expect(m.html).toContain("123456");
  });
});
