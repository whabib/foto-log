/**
 * Turning a member's About Me (Markdown they wrote) or profile bio (plain
 * text) into HTML that's safe to put on the page.
 *
 * Nothing the member writes becomes markup of its own: raw HTML is shown as
 * text, images aren't loaded, and the only links are web addresses that show
 * exactly where they go. A Markdown link like [my site](https://…) keeps its
 * label and shows its address next to it, so no link can say one thing and
 * open another.
 */
import { Marked, type Tokens } from "marked";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** `href` as a link-safe http(s) URL, or null. */
function webUrl(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A link whose text is its own address. */
function anchor(href: string, shown: string): string {
  return `<a href="${escapeHtml(href)}" rel="nofollow ugc noopener" target="_blank">${escapeHtml(shown)}</a>`;
}

const markdown = new Marked({
  gfm: true,
  breaks: true,
  async: false,
  renderer: {
    // Raw HTML is shown as typed.
    html({ text }) {
      return escapeHtml(text);
    },
    // Headings would compete with the page's own; they become bold lines.
    heading({ tokens }) {
      return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>\n`;
    },
    // Images aren't loaded (they could track who reads the page); their alt text stays.
    image({ text }) {
      return escapeHtml(text);
    },
    link(token: Tokens.Link) {
      const url = webUrl(token.href);
      // A bare address (or <address>) the member typed: the text is the link.
      const bare = token.text === token.raw.replace(/^<|>$/g, "");
      if (url && bare) return anchor(url, token.text);
      const label = this.parser.parseInline(token.tokens);
      // Mail addresses and anything else that isn't a web page stay text.
      if (!url) return bare ? escapeHtml(token.text) : label;
      // The label, then where it really goes.
      return `${label} (${anchor(url, url)})`;
    },
  },
});

/** The member's About Me (Markdown) as safe HTML. */
export function renderAboutMe(text: string): string {
  return markdown.parse(text) as string;
}

// http(s) addresses in plain text, without trailing punctuation.
const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/g;

/** A plain-text bio as safe HTML: line breaks kept, web addresses linked. */
export function renderBio(text: string): string {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = webUrl(m[0]);
    if (!url) continue;
    html += escapeHtml(text.slice(last, m.index)) + anchor(url, m[0]);
    last = m.index + m[0].length;
  }
  html += escapeHtml(text.slice(last));
  return html
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** An About Me or bio, by where it came from, as safe HTML. */
export function renderAbout(about: { text: string; source: "foto-log" | "bio" }): string {
  return about.source === "foto-log" ? renderAboutMe(about.text) : renderBio(about.text);
}
