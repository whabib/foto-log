import type { Metadata } from "next";
import { baseUrl } from "@/lib/config";
import Header from "./components/Header";
import "./globals.css";

export const metadata: Metadata = {
  // For the address of opengraph-image.png, the link preview of pages without their own.
  metadataBase: new URL(baseUrl),
  title: "Foto-log",
  description: "One photo a day, on the open web.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <Header />
        {children}
      </body>
    </html>
  );
}
