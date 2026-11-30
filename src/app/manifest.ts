import type { MetadataRoute } from "next";

// Colours mirror the design tokens in src/app/globals.css (light theme): --primary and
// --background. src/app/manifest.test.ts fails if they drift apart.
export const MANIFEST_THEME_COLOR = "#2563eb";
export const MANIFEST_BACKGROUND_COLOR = "#ffffff";

/**
 * Web app manifest (served at /manifest.webmanifest). Makes MoneyPilot installable.
 *
 * There is deliberately no service worker: installability does not need one in current Chrome,
 * and the app only holds financial data behind a session cookie, so nothing should be cached
 * offline. Without a worker the installed app simply needs the network, like the website.
 * The middleware serves .webmanifest and .png files without a session so browsers can read
 * them before sign-in.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/dashboard",
    name: "MoneyPilot",
    short_name: "MoneyPilot",
    description: "Track your income, expenses, and budgets with MoneyPilot",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: MANIFEST_BACKGROUND_COLOR,
    theme_color: MANIFEST_THEME_COLOR,
    categories: ["finance"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
