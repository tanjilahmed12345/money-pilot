import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppShell } from "@/components/shared/AppShell";

export const metadata: Metadata = {
  title: "MoneyPilot - Personal Finance Dashboard",
  description: "Track your income, expenses, and budgets with MoneyPilot",
  // The manifest link is generated from src/app/manifest.ts.
  icons: {
    icon: "/favicon.svg",
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: { capable: true, title: "MoneyPilot", statusBarStyle: "default" },
};

// viewport-fit=cover lets the mobile bottom nav pad for the home indicator via env(safe-area-inset-*).
// themeColor tints the browser/installed-app title bar with the --background token of each theme.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

// Detect system preference before React hydration to prevent FOUC.
const themeScript = `
(function() {
  try {
    var isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (isDark) document.documentElement.classList.add('dark');
  } catch(e) {}
})();
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
