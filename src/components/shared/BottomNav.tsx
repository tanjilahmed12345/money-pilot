"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/utils";
import { BOTTOM_NAV, isActiveRoute } from "@/lib/nav";
import { NAV_ICONS } from "./nav-icons";
import { useQuickAdd } from "./QuickAdd";

interface BottomNavProps {
  moreOpen: boolean;
  onMore: () => void;
}

const SLOT =
  "flex min-h-14 w-full min-w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-[11px] font-medium leading-tight transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--primary)]";

/**
 * Mobile bottom navigation (hidden from lg up): Home, Transactions, a centre quick-add button, Budget and
 * More, which opens the grouped slide-over with every page. Slots are at least 44px (min-h-14, min-w-11)
 * and the bar pads for the home indicator through env(safe-area-inset-bottom).
 */
export function BottomNav({ moreOpen, onMore }: BottomNavProps) {
  const pathname = usePathname();
  const { openQuickAdd } = useQuickAdd();

  return (
    <nav
      aria-label="Quick navigation"
      className="lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--card)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      <ul className="mx-auto flex max-w-lg items-stretch px-1 py-1">
        {BOTTOM_NAV.map((item) => {
          if (item.kind === "link") {
            const active = isActiveRoute(pathname, item.href);
            return (
              <li key={item.href} className="min-w-0 flex-1">
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    SLOT,
                    active
                      ? "text-[var(--primary)] bg-[var(--primary)]/10"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  )}
                >
                  <span aria-hidden="true">{NAV_ICONS[item.icon]}</span>
                  <span className="max-w-full truncate">{item.label}</span>
                </Link>
              </li>
            );
          }
          if (item.kind === "quick-add") {
            return (
              <li key="quick-add" className="flex w-16 shrink-0 items-center justify-center">
                <button
                  type="button"
                  onClick={openQuickAdd}
                  aria-label={item.label}
                  aria-keyshortcuts="N"
                  className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] shadow-md transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
                >
                  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </li>
            );
          }
          return (
            <li key="more" className="min-w-0 flex-1">
              <button
                type="button"
                onClick={onMore}
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                className={cn(SLOT, "text-[var(--muted-foreground)] hover:text-[var(--foreground)]")}
              >
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />
                </svg>
                <span>{item.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
