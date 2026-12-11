import type { Metadata } from "next";
import { loadMarkdownPage } from "@/lib/markdown-page";

export const metadata: Metadata = { title: "Privacy Policy · Foto-log" };

/** The privacy policy, written in content/privacy.md. */
export default async function PrivacyPage() {
  const html = await loadMarkdownPage("privacy");
  return <main className="faq-page" dangerouslySetInnerHTML={{ __html: html }} />;
}
