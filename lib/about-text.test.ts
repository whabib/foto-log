import { describe, expect, it } from "vitest";
import { renderAbout, renderAboutMe, renderBio } from "./about-text";

describe("renderAboutMe", () => {
  it("formats Markdown", () => {
    const html = renderAboutMe("I like **film** and _light_.\n\n- one\n- two");
    expect(html).toContain("<strong>film</strong>");
    expect(html).toContain("<em>light</em>");
    expect(html).toContain("<li>one</li>");
  });

  it("shows raw HTML as text", () => {
    const html = renderAboutMe('<script>alert(1)</script>\n\nhi <img src=x onerror="alert(1)"> <b>bold</b>');
    expect(html).not.toMatch(/<script|<img|<b>/i);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("links bare web addresses as themselves", () => {
    const html = renderAboutMe("See https://example.com/a?b=1 and www.example.org.");
    expect(html).toContain('<a href="https://example.com/a?b=1" rel="nofollow ugc noopener" target="_blank">https://example.com/a?b=1</a>');
    expect(html).toContain('<a href="http://www.example.org/" rel="nofollow ugc noopener" target="_blank">www.example.org</a>');
  });

  it("shows where a labeled link really goes", () => {
    const html = renderAboutMe("[my bank](https://evil.example/login)");
    expect(html).toContain('my bank (<a href="https://evil.example/login"');
    expect(html).toContain(">https://evil.example/login</a>)");
    const spoof = renderAboutMe("[https://bank.example](https://evil.example)");
    expect(spoof).not.toContain('href="https://bank.example');
    expect(spoof).toContain('href="https://evil.example/"');
    expect(spoof).toContain(">https://evil.example/</a>)");
  });

  it("drops links that aren't web pages", () => {
    for (const src of ["[x](javascript:alert(1))", "<javascript:alert(1)>", "[x](data:text/html,hi)", "<me@example.com>"]) {
      const html = renderAboutMe(src);
      expect(html).not.toContain("<a ");
      expect(html).not.toMatch(/href=/);
    }
  });

  it("escapes quotes in addresses", () => {
    const html = renderAboutMe('https://example.com/"onmouseover="alert(1)');
    expect(html).not.toContain('"onmouseover="');
  });

  it("doesn't load images", () => {
    const html = renderAboutMe("![a cat](https://tracker.example/pixel.gif)");
    expect(html).not.toContain("<img");
    expect(html).toContain("a cat");
  });

  it("turns headings into bold lines", () => {
    expect(renderAboutMe("# Hello")).toBe("<p><strong>Hello</strong></p>\n");
  });

  it("keeps single line breaks", () => {
    expect(renderAboutMe("one\ntwo")).toContain("one<br>two");
  });
});

describe("renderBio", () => {
  it("escapes, keeps line breaks and links addresses", () => {
    expect(renderBio("Hi <b>there</b>\nhttps://example.com/x.\n\n**not markdown**")).toBe(
      '<p>Hi &lt;b&gt;there&lt;/b&gt;<br><a href="https://example.com/x" rel="nofollow ugc noopener" target="_blank">https://example.com/x</a>.</p>\n<p>**not markdown**</p>',
    );
  });
});

describe("renderAbout", () => {
  it("uses Markdown only for foto-log's About Me", () => {
    expect(renderAbout({ text: "**hi**", source: "foto-log" })).toContain("<strong>");
    expect(renderAbout({ text: "**hi**", source: "bio" })).toBe("<p>**hi**</p>");
  });
});
