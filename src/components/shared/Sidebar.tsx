"use client";

import Link from "next/link";
import { useEffect, useId, useRef } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@/utils";
import { Logo } from "@/components/ui/Logo";
import { useDialogA11y } from "@/components/ui/useDialogA11y";
import { NAV_SECTIONS, isActiveRoute } from "@/lib/nav";
import { NAV_ICONS } from "./nav-icons";

interface SidebarProps {
  mobileOpen: boolean;
  onMobileClose: () => void;
}

export function Sidebar({ mobileOpen, onMobileClose }: SidebarProps) {
  const pathname = usePathname();
  const mobileMenuRef = useRef<HTMLElement>(null);
  // The nav renders twice (desktop aside and mobile slide-over), so heading ids need a per-copy prefix.
  const uid = useId();
  // The slide-over menu behaves as a modal dialog: focus trap, Escape, scroll lock, focus return.
  useDialogA11y(mobileOpen, onMobileClose, mobileMenuRef);

  // The slide-over is lg:hidden. If the viewport grows past lg while it is open, close it so the
  // scroll lock and focus trap cannot outlive the visible menu.
  useEffect(() => {
    if (!mobileOpen) return;
    const mql = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) onMobileClose();
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [mobileOpen, onMobileClose]);

  const renderContent = (variant: "desktop" | "mobile") => (
    <>
      {/* Logo */}
      <Link href="/dashboard" onClick={onMobileClose} className="flex items-center gap-3 px-5 h-16 border-b border-[var(--border)] shrink-0 hover:bg-[var(--accent)] transition-colors">
        <Logo size={32} />
        <span className="text-base font-semibold text-[var(--foreground)] tracking-tight">MoneyPilot</span>
      </Link>

      {/* Nav sections */}
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {NAV_SECTIONS.map((section) => (
          <div key={section.id}>
            <h2
              id={`${uid}-${variant}-${section.id}`}
              className="px-3 mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]"
            >
              {section.title}
            </h2>
            <ul aria-labelledby={`${uid}-${variant}-${section.id}`} className="space-y-0.5">
              {section.items.map((item) => {
                const active = isActiveRoute(pathname, item.href);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={onMobileClose}
                      className={cn(
                        "group flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-all duration-150 relative",
                        active
                          ? "bg-[var(--primary)]/10 text-[var(--primary)]"
                          : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                      )}
                    >
                      {active && (
                        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-[var(--primary)]" />
                      )}
                      <span aria-hidden="true" className={cn(
                        "transition-colors",
                        active ? "text-[var(--primary)]" : "text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]"
                      )}>
                        {NAV_ICONS[item.icon]}
                      </span>
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex flex-col w-60 border-r border-[var(--border)] bg-[var(--sidebar)] h-screen fixed left-0 top-0 z-30">
        {renderContent("desktop")}
      </aside>

      {/* Mobile Sidebar Overlay */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={onMobileClose}
          />
          <aside
            ref={mobileMenuRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            tabIndex={-1}
            className="relative flex flex-col w-72 max-w-[80vw] h-full bg-[var(--sidebar)] border-r border-[var(--border)] shadow-2xl outline-none animate-[slideIn_0.2s_ease-out]"
          >
            {renderContent("mobile")}
          </aside>
        </div>
      )}
    </>
  );
}
