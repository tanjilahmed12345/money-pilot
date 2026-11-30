"use client";

import { useEffect } from "react";

// Replaces the root layout when it fails, so it renders its own <html>/<body> and cannot
// rely on app providers or the Tailwind token classes. Colours mirror globals.css tokens.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Global error:", error);
  }, [error]);

  return (
    <html lang="en">
      <head>
        <style>{`
          body { margin: 0; background: #ffffff; color: #0a0a0a; font-family: system-ui, -apple-system, sans-serif; }
          .ge-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
          .ge-card { max-width: 28rem; width: 100%; text-align: center; padding: 24px; border: 1px solid #e5e7eb; border-radius: 12px; background: #ffffff; box-sizing: border-box; }
          .ge-card h1 { font-size: 1.125rem; font-weight: 600; margin: 0 0 8px; }
          .ge-card p { font-size: 0.875rem; color: #6b7280; margin: 0 0 20px; }
          .ge-actions { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
          .ge-btn { font: inherit; font-size: 0.875rem; font-weight: 500; padding: 8px 16px; border-radius: 8px; cursor: pointer; text-decoration: none; border: 1px solid #e5e7eb; background: #ffffff; color: #0a0a0a; }
          .ge-btn-primary { background: #2563eb; border-color: #2563eb; color: #ffffff; }
          .ge-btn:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
          @media (prefers-color-scheme: dark) {
            body { background: #0a0a0a; color: #fafafa; }
            .ge-card { background: #111111; border-color: #27272a; }
            .ge-card p { color: #a1a1aa; }
            .ge-btn { background: #111111; border-color: #27272a; color: #fafafa; }
            .ge-btn-primary { background: #3b82f6; border-color: #3b82f6; color: #ffffff; }
          }
        `}</style>
      </head>
      <body>
        <div className="ge-wrap">
          <div role="alert" className="ge-card">
            <h1>Something went wrong</h1>
            <p>MoneyPilot hit an unexpected problem. Your data is safe. Try again, or reload from the start.</p>
            <div className="ge-actions">
              <button type="button" className="ge-btn ge-btn-primary" onClick={() => reset()}>
                Try again
              </button>
              {/* Plain anchor on purpose: a full reload recovers a broken root tree. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/dashboard" className="ge-btn">
                Go to dashboard
              </a>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
