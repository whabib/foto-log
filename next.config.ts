import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // We don't use next/image, but Next's built-in image resizer (/_next/image)
  // is on by default and would process members' images from /api/blob, so it's
  // turned off.
  images: { unoptimized: true },
  // The FAQ, privacy and terms pages read their Markdown at request time.
  outputFileTracingIncludes: {
    "/faq": ["./content/**/*"],
    "/privacy": ["./content/**/*"],
    "/terms": ["./content/**/*"],
  },
  async headers() {
    return [
      {
        // Keep every page and image out of search results and AI datasets,
        // for crawlers that fetch a page despite robots.txt.
        source: "/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, noimageindex, noai, noimageai" }],
      },
      {
        source: "/:path*",
        headers: [
          // Browsers go straight to HTTPS for a year after a visit (they
          // ignore this over plain HTTP, so local dev isn't affected). Only
          // this host: subdomains are the PDS's.
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          // No other site may show foto-log in a frame, where it could trick
          // members into clicking its buttons. The first is for old browsers.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
