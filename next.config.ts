import type { NextConfig } from "next";

/**
 * Content-Security-Policy without nonces (the middleware is owned by another
 * task). 'unsafe-inline' scripts are needed for Next.js hydration payloads and
 * the theme script in src/app/layout.tsx. The app loads nothing from external
 * origins in the browser (system fonts, same-origin API, Groq is server-side),
 * so every fetch/resource directive stays on 'self'. data:/blob: images cover
 * html-to-image + jspdf report export and Recharts.
 */
export function buildCsp(isProduction: boolean): string {
  const scriptSrc = ["'self'", "'unsafe-inline'"];
  // React/Next dev tooling (Fast Refresh, stack reconstruction) uses eval.
  if (!isProduction) scriptSrc.push("'unsafe-eval'");

  return [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Content-Security-Policy",
            value: buildCsp(process.env.NODE_ENV === "production"),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
