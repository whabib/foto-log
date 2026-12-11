import { readFile } from "node:fs/promises";
import path from "node:path";
import { marked } from "marked";

/**
 * Pages written in Markdown under content/ (the FAQ, the privacy policy, the
 * terms). Each file is read and parsed once per server instance;
 * next.config.ts ships content/ with the build.
 */
const cache = new Map<string, Promise<string>>();

/** The HTML of content/`name`.md. */
export function loadMarkdownPage(name: string): Promise<string> {
  let html = cache.get(name);
  if (!html) {
    html = readFile(path.join(process.cwd(), "content", `${name}.md`), "utf8")
      .then((markdown) => marked.parse(markdown))
      .catch((err) => {
        cache.delete(name);
        throw err;
      });
    cache.set(name, html);
  }
  return html;
}
