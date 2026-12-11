import type { Metadata } from "next";
import { loadMarkdownPage } from "@/lib/markdown-page";

export const metadata: Metadata = { title: "FAQ · Foto-log" };

/** The FAQ, written in content/faq.md. Renders per request so the shared header shows who's signed in. */
export default async function FaqPage() {
  const html = await loadMarkdownPage("faq");
  return <main className="faq-page" dangerouslySetInnerHTML={{ __html: html }} />;
}
