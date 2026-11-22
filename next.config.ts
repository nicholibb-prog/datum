import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

const nextConfig: NextConfig = {
  // Item 172: the CSP is built per request in `src/proxy.ts`, because it now
  // carries a nonce. A second policy here would be intersected by the browser
  // and would silently drop the nonce sources.
  // npm run dev binds 127.0.0.1 unless DASH_TOKEN is set. The allow-list keeps
  // the dev socket working when the page is opened on that host.
  allowedDevOrigins: ["127.0.0.1"],
  // A verification build can go somewhere other than `.next`, so a change can
  // be proven on a second port while the live desk keeps serving the running
  // build. Default stays `.next` for every normal start.
  distDir: (process.env.DATUM_DIST_DIR ?? "").trim() || ".next",
  cacheComponents: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          ...(isDev ? [] : [{ key: "X-Frame-Options", value: "DENY" }]),
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
