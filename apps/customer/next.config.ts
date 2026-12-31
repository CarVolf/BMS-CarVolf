import type { NextConfig } from "next";

const dev = process.env.NODE_ENV === "development";

/** Google's button (src/components/google-button.tsx) needs its script, frame and styles; only when it is set up. */
const google = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ? " https://accounts.google.com/gsi/" : "";

/** Same policy as the garage app (apps/garage/next.config.ts), without the hosts this app doesn't use. */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}${google && `${google}client`}`,
  `style-src 'self' 'unsafe-inline'${google && `${google}style`}`,
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws: wss:" : ""}${google}`,
  `frame-src ${google || "'none'"}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
