import type { Metadata } from "next";
import { loadMarkdownPage } from "@/lib/markdown-page";

export const metadata: Metadata = { title: "Terms of Service · Foto-log" };

/** The Terms of Service, written in content/terms.md. */
export default async function TermsPage() {
  const html = await loadMarkdownPage("terms");
  return <main className="faq-page" dangerouslySetInnerHTML={{ __html: html }} />;
}
