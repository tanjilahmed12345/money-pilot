"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { ThemeProvider } from "./ThemeProvider";
import { Sidebar } from "./Sidebar";
import { BottomNav } from "./BottomNav";
import { QuickAddProvider } from "./QuickAdd";
import { Header } from "./Header";
import { useDbHydration } from "@/hooks/useDbHydration";
import { useEnsureNetWorthSnapshot } from "@/hooks/useEnsureNetWorthSnapshot";
import { useApplyRecurring } from "@/hooks/useApplyRecurring";
import { useStore } from "@/store";
import { PageSkeleton } from "@/components/ui/Skeleton";
import { ToastProvider, useToast } from "@/components/ui/Toast";

// Lives inside ToastProvider so the hook can report what it applied.
function RecurringAutoApply({ ready }: { ready: boolean }) {
  const { toast } = useToast();
  useApplyRecurring(ready, (count, firstTitle) =>
    toast(
      count === 1 ? `Auto-applied: ${firstTitle}` : `Added ${count} recurring transactions`,
      "info"
    )
  );
  return null;
}

export function ClientLayout({ children }: { children: React.ReactNode }) {
  const hydrated = useDbHydration();
  const hydrationError = useStore((s) => s._hydrationError);
  const hydrateFromDb = useStore((s) => s.hydrateFromDb);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();
  useEnsureNetWorthSnapshot(hydrated && !hydrationError);

  if (!hydrated) {
    return (
      <div className="lg:ml-60 min-h-screen">
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          <PageSkeleton pathname={pathname} />
        </div>
      </div>
    );
  }

  if (hydrationError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-xl border border-[var(--border)] bg-[var(--card)] p-6 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-full bg-[var(--destructive)]/10 flex items-center justify-center">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--destructive)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-[var(--foreground)]">Failed to load data</h2>
          <p className="text-sm text-[var(--muted-foreground)]">{hydrationError}</p>
          <button
            onClick={() => hydrateFromDb()}
            className="px-4 py-2 rounded-lg bg-[var(--primary)] text-white text-sm font-medium hover:opacity-90 transition-opacity"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <ThemeProvider>
      <ToastProvider>
        <RecurringAutoApply ready={!hydrationError} />
        <QuickAddProvider>
          <Sidebar
            mobileOpen={mobileOpen}
            onMobileClose={() => setMobileOpen(false)}
          />
          {/* Bottom padding clears the fixed mobile bottom nav (about 4.5rem tall) plus the safe-area inset. */}
          <main className="lg:ml-60 min-h-screen pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
            <Header onMobileMenuToggle={() => setMobileOpen((o) => !o)} />
            <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
              {children}
            </div>
          </main>
          <BottomNav moreOpen={mobileOpen} onMore={() => setMobileOpen(true)} />
        </QuickAddProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
