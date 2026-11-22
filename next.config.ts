import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Dev preview in Cursor is an iframe. frame-ancestors 'none' paints that
  // panel blank. Production still refuses to be framed.
  isDev ? "frame-ancestors *" : "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // npm run dev binds 127.0.0.1 unless DASH_TOKEN is set. The allow-list keeps
  // the dev socket working when the page is opened on that host.
  allowedDevOrigins: ["127.0.0.1"],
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
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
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
