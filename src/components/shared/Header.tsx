"use client";

import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useStore } from "@/store";
import { useQuickAdd } from "./QuickAdd";
import { searchTransactions, transactionSearchHref } from "@/lib/transaction-search";
import { formatCurrency, formatDate } from "@/utils";

// ─── Search Index ────────────────────────────────────────────
const SEARCH_INDEX = [
  { label: "Budget Alerts", page: "Dashboard", href: "/dashboard#budget-alerts" },
  { label: "Spending Anomaly Alerts", page: "Dashboard", href: "/dashboard#spending-anomalies" },
  { label: "Total Balance", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Monthly Income", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Monthly Expenses", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Savings Rate", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Due This Week", page: "Dashboard", href: "/dashboard#due-this-week" },
  { label: "Recent Transactions", page: "Dashboard", href: "/dashboard#recent-transactions" },
  { label: "AI Spending Insight", page: "Dashboard", href: "/dashboard#ai-insight" },
  { label: "Spending Breakdown", page: "Dashboard", href: "/dashboard#spending-breakdown" },
  { label: "Transactions", page: "Transactions", href: "/transactions" },
  { label: "Transaction Filters", page: "Transactions", href: "/transactions#transaction-filters" },
  { label: "Analytics Overview", page: "Analytics", href: "/analytics" },
  { label: "Category-wise Expenses", page: "Analytics", href: "/analytics#category-expenses" },
  { label: "Spending Trend", page: "Analytics", href: "/analytics#spending-trend" },
  { label: "Budget", page: "Budget", href: "/budget" },
  { label: "Recurring Transactions", page: "Recurring", href: "/recurring" },
  { label: "Savings Goals", page: "Goals", href: "/goals" },
  { label: "Net Worth", page: "Net Worth", href: "/net-worth" },
  { label: "Calendar", page: "Calendar", href: "/calendar" },
  { label: "Reports", page: "Reports", href: "/reports" },
  { label: "Export PDF", page: "Reports", href: "/reports" },
  { label: "Import Transactions", page: "Import CSV", href: "/import" },
  { label: "Settings", page: "Settings", href: "/settings" },
  { label: "Theme", page: "Settings", href: "/settings#appearance" },
  { label: "Currency", page: "Settings", href: "/settings#appearance" },
  { label: "Categories", page: "Settings", href: "/settings#categories-section" },
  { label: "Data Management", page: "Settings", href: "/settings#data-management" },
];

function searchIndex(query: string) {
  if (!query.trim()) return [];
  const q = query.toLowerCase();
  const matches = SEARCH_INDEX.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.page.toLowerCase().includes(q)
  );
  const seen = new Map<string, { label: string; locations: { page: string; href: string }[] }>();
  for (const m of matches) {
    if (!seen.has(m.label)) seen.set(m.label, { label: m.label, locations: [] });
    const entry = seen.get(m.label)!;
    if (!entry.locations.some((l) => l.href === m.href)) {
      entry.locations.push({ page: m.page, href: m.href });
    }
  }
  return Array.from(seen.values()).slice(0, 8);
}

// ─── Page title + subtitle from path ─────────────────────────
const PAGE_META: Record<string, { title: string; subtitle: string }> = {
  "/dashboard": { title: "Dashboard", subtitle: "Your financial overview" },
  "/transactions": { title: "Transactions", subtitle: "Manage your income and expenses" },
  "/analytics": { title: "Analytics", subtitle: "Visualize your financial data" },
  "/budget": { title: "Budget", subtitle: "Set and track spending limits" },
  "/recurring": { title: "Recurring", subtitle: "Subscriptions, bills & repeating payments" },
  "/goals": { title: "Goals", subtitle: "Track your savings targets" },
  "/net-worth": { title: "Net Worth", subtitle: "Assets, liabilities & overall wealth" },
  "/calendar": { title: "Calendar", subtitle: "Daily expense overview" },
  "/reports": { title: "Reports", subtitle: "Financial summaries and exports" },
  "/import": { title: "Import CSV", subtitle: "Import transactions from a bank statement" },
  "/settings": { title: "Settings", subtitle: "Customize your experience" },
  "/lend-borrow": { title: "Lend & Borrow", subtitle: "Track money you lend or borrow" },
};

function useIsDark() {
  const theme = useStore((s) => s.settings.theme);
  const [isDark, setIsDark] = useState(false);
  useEffect(() => {
    if (theme === "system") {
      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      setIsDark(mql.matches);
      const handler = (e: MediaQueryListEvent) => setIsDark(e.matches);
      mql.addEventListener("change", handler);
      return () => mql.removeEventListener("change", handler);
    }
    setIsDark(theme === "dark");
  }, [theme]);
  return isDark;
}

interface HeaderProps {
  onMobileMenuToggle: () => void;
}

export function Header({ onMobileMenuToggle }: HeaderProps) {
  const isDark = useIsDark();
  const setTheme = useStore((s) => s.setTheme);
  const toggleTheme = () => setTheme(isDark ? "light" : "dark");
  const router = useRouter();
  const pathname = usePathname();
  const { openQuickAdd } = useQuickAdd();

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  // On phones the search field lives in an overlay that covers the header bar; sm+ shows it inline.
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const mobileSearchBtnRef = useRef<HTMLButtonElement>(null);
  // Escape/Cancel hand focus back to the search button once the overlay (and its inert siblings) are gone.
  const restoreSearchFocus = useRef(false);
  const mobileSearchOpenRef = useRef(false);

  const transactions = useStore((s) => s.transactions);
  const currency = useStore((s) => s.settings.currency);

  const results = searchIndex(query);
  const txResults = useMemo(() => searchTransactions(transactions, query), [transactions, query]);
  const pageMeta = PAGE_META[pathname];
  const pageTitle = pageMeta?.title || "MoneyPilot";
  const pageSubtitle = pageMeta?.subtitle;

  // Fetch user info
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => d.user && setUser(d.user))
      .catch(() => {});
  }, []);

  // The overlay input only becomes visible after this render, so focus it from an effect.
  useEffect(() => {
    mobileSearchOpenRef.current = mobileSearchOpen;
    if (mobileSearchOpen) {
      inputRef.current?.focus();
    } else if (restoreSearchFocus.current) {
      restoreSearchFocus.current = false;
      mobileSearchBtnRef.current?.focus();
    }
  }, [mobileSearchOpen]);

  // Close and give focus back to the trigger (Escape, Cancel).
  const closeMobileSearch = useCallback(() => {
    restoreSearchFocus.current = true;
    setMobileSearchOpen(false);
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  // Growing past the sm breakpoint turns the overlay into the inline field, so drop the overlay state
  // (otherwise the other header controls would stay inert).
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 640px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setMobileSearchOpen(false);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // Ctrl+K shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        // Below sm the input is hidden until the overlay is open.
        if (window.matchMedia("(max-width: 639px)").matches) setMobileSearchOpen(true);
        inputRef.current?.focus();
        setOpen(true);
      }
      if (e.key === "Escape") {
        if (mobileSearchOpenRef.current) closeMobileSearch();
        setOpen(false);
        setUserMenuOpen(false);
        inputRef.current?.blur();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [closeMobileSearch]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
        setMobileSearchOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const navigate = useCallback(
    (href: string) => {
      const [path, hash] = href.split("#");
      router.push(path);
      setQuery("");
      setOpen(false);
      setMobileSearchOpen(false);
      setActiveIndex(-1);
      if (hash) {
        const scrollToHash = () => {
          const el = document.getElementById(hash);
          if (el) {
            const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
            el.style.outline = "2px solid var(--primary)";
            el.style.outlineOffset = "4px";
            el.style.borderRadius = "12px";
            el.style.transition = "outline-color 1.5s ease";
            setTimeout(() => {
              el.style.outlineColor = "transparent";
              setTimeout(() => { el.style.outline = ""; el.style.outlineOffset = ""; el.style.borderRadius = ""; el.style.transition = ""; }, 500);
            }, 1500);
          }
        };
        setTimeout(scrollToHash, 100);
        setTimeout(scrollToHash, 300);
      }
    },
    [router]
  );

  // Pages first, then transactions; the option index (aria-activedescendant) runs across both groups.
  const pageItems = results.flatMap((r) =>
    r.locations.map((loc) => ({ label: r.label, ...loc }))
  );
  const flatItems = [
    ...pageItems.map((p) => ({ href: p.href })),
    ...txResults.map((t) => ({ href: transactionSearchHref(t) })),
  ];
  const resultCount = flatItems.length;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, flatItems.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && activeIndex >= 0 && flatItems[activeIndex]) { e.preventDefault(); navigate(flatItems[activeIndex].href); }
  };

  const initials = user?.name
    ? user.name.split(" ").map((w) => w[0]).join("").toUpperCase().slice(0, 2)
    : "?";

  return (
    <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--background)]/80 backdrop-blur-lg">
      <div className="mx-auto flex items-center h-16 max-w-7xl px-4 sm:px-6 lg:px-8">
      {/* Left: Mobile menu + Page title */}
      <div className="flex items-center gap-3 min-w-0" inert={mobileSearchOpen}>
        <button
          onClick={onMobileMenuToggle}
          className="lg:hidden shrink-0 flex h-10 w-10 items-center justify-center -ml-2 rounded-lg text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
          aria-label="Open menu"
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" />
          </svg>
        </button>
        <div className="min-w-0">
          <h1 className="text-base font-semibold text-[var(--foreground)] truncate leading-tight">{pageTitle}</h1>
          {pageSubtitle && (
            <p className="text-xs text-[var(--muted-foreground)] truncate hidden sm:block">{pageSubtitle}</p>
          )}
        </div>
      </div>

      {/* Center: Search */}
      <div
        ref={dropdownRef}
        onBlur={(e) => {
          if (mobileSearchOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) setMobileSearchOpen(false);
        }}
        className={
          mobileSearchOpen
            ? "fixed inset-x-0 top-0 z-30 flex h-16 items-center gap-2 border-b border-[var(--border)] bg-[var(--background)] px-4 sm:relative sm:inset-auto sm:z-auto sm:mx-4 sm:block sm:h-auto sm:max-w-md sm:flex-1 sm:border-0 sm:bg-transparent sm:px-0"
            : "relative mx-4 hidden max-w-md flex-1 sm:block"
        }
      >
        <div className="relative min-w-0 flex-1 sm:flex-none">
          <svg
            aria-hidden="true"
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
            width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setOpen(true); setActiveIndex(-1); }}
            onFocus={() => query && setOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder="Search..."
            aria-label="Search pages, settings and transactions"
            aria-keyshortcuts="Control+K Meta+K"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open && resultCount > 0}
            aria-controls="header-search-results"
            aria-activedescendant={open && activeIndex >= 0 ? `header-search-option-${activeIndex}` : undefined}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--muted)]/50 py-2 pl-9 pr-20 text-sm text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/30 focus:border-[var(--primary)]/40 focus:bg-[var(--card)] transition-all"
          />
          <kbd aria-hidden="true" className="absolute right-3 top-1/2 -translate-y-1/2 hidden md:inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 text-xs font-medium text-[var(--muted-foreground)]">
            Ctrl K
          </kbd>
        </div>

        {mobileSearchOpen && (
          <button
            type="button"
            onClick={closeMobileSearch}
            className="shrink-0 min-h-10 rounded-lg px-3 text-sm font-medium text-[var(--primary)] hover:bg-[var(--accent)] sm:hidden"
          >
            Cancel
          </button>
        )}

        {/* Search Results */}
        {open && resultCount > 0 && (
          <div className="absolute top-full left-0 right-0 mt-2 rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl overflow-hidden">
            <div id="header-search-results" role="listbox" aria-label="Search results" onMouseDown={(e) => e.preventDefault()}>
            {results.length > 0 && (
            <div role="group" aria-labelledby="header-search-group-pages">
            <p id="header-search-group-pages" className="px-3 py-2 border-b border-[var(--border)] text-xs font-medium text-[var(--muted-foreground)] uppercase tracking-wide">Pages</p>
            {(() => {
              let flatIndex = -1;
              return results.map((result) => (
                <div key={result.label}>
                  {result.locations.map((loc) => {
                    flatIndex++;
                    const idx = flatIndex;
                    return (
                      <button
                        key={`${result.label}-${loc.href}`}
                        id={`header-search-option-${idx}`}
                        role="option"
                        aria-selected={idx === activeIndex}
                        tabIndex={-1}
                        onClick={() => navigate(loc.href)}
                        className={`flex items-center gap-3 w-full px-3 py-2.5 text-left text-sm transition-colors ${
                          idx === activeIndex
                            ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "hover:bg-[var(--accent)]"
                        }`}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 opacity-40">
                          <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
                        </svg>
                        <span className="flex-1 truncate font-medium">{result.label}</span>
                        <span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${
                          idx === activeIndex
                            ? "bg-white/20 text-[var(--primary-foreground)]"
                            : "bg-[var(--muted)] text-[var(--muted-foreground)]"
                        }`}>
                          {loc.page}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ));
            })()}
            </div>
            )}
            {txResults.length > 0 && (
            <div role="group" aria-labelledby="header-search-group-transactions">
            <p id="header-search-group-transactions" className={`px-3 py-2 border-b border-[var(--border)] text-xs font-medium text-[var(--muted-foreground)] uppercase tracking-wide ${results.length > 0 ? "border-t" : ""}`}>Transactions</p>
            {txResults.map((t, i) => {
              const idx = pageItems.length + i;
              const active = idx === activeIndex;
              const sign = t.type === "income" ? "+" : t.type === "expense" ? "-" : "";
              return (
                <button
                  key={t.id}
                  id={`header-search-option-${idx}`}
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  onClick={() => navigate(transactionSearchHref(t))}
                  className={`flex items-center gap-3 w-full px-3 py-2.5 text-left text-sm transition-colors ${
                    active
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "hover:bg-[var(--accent)]"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{t.title}</span>
                    <span className={`block text-xs ${active ? "text-[var(--primary-foreground)]/80" : "text-[var(--muted-foreground)]"}`}>
                      {formatDate(t.date)}
                    </span>
                  </span>
                  <span
                    className="shrink-0 font-semibold"
                    style={active ? undefined : { color: t.type === "income" ? "var(--success-text)" : t.type === "expense" ? "var(--danger-text)" : "var(--muted-foreground)" }}
                  >
                    {sign}{formatCurrency(t.amount, currency, { compact: true })}
                  </span>
                </button>
              );
            })}
            </div>
            )}
            </div>
          </div>
        )}

        {open && query.trim() && resultCount === 0 && (
          <div role="status" className="absolute top-full left-0 right-0 mt-2 rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl p-4 text-center text-sm text-[var(--muted-foreground)]">
            No results for &ldquo;{query}&rdquo;
          </div>
        )}
      </div>

      {/* Right: Actions */}
      <div className="flex items-center gap-1 ml-auto shrink-0" inert={mobileSearchOpen}>
        {/* Mobile search trigger */}
        <button
          ref={mobileSearchBtnRef}
          type="button"
          onClick={() => setMobileSearchOpen(true)}
          aria-expanded={mobileSearchOpen}
          className="sm:hidden flex h-10 w-10 items-center justify-center rounded-lg text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
          aria-label="Search"
        >
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
          </svg>
        </button>

        {/* Quick add (desktop; on mobile the bottom nav has the "+") */}
        <button
          type="button"
          onClick={openQuickAdd}
          aria-keyshortcuts="N"
          className="mr-1 hidden min-h-10 items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 text-sm font-medium text-[var(--primary-foreground)] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] lg:inline-flex"
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add
          <kbd aria-hidden="true" className="rounded border border-white/30 px-1 text-[10px] font-semibold leading-4">N</kbd>
        </button>

        {/* Theme toggle */}
        <button
          onClick={toggleTheme}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          className="flex min-h-10 min-w-10 items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
        >
          {isDark ? (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
            </svg>
          ) : (
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          )}
          <span className="hidden sm:inline text-xs font-medium">{isDark ? "Light" : "Dark"}</span>
        </button>

        {/* User menu */}
        <div ref={userMenuRef} className="relative ml-1">
          <button
            onClick={() => setUserMenuOpen(!userMenuOpen)}
            aria-label={user?.name ? `Account menu, ${user.name}` : "Account menu"}
            aria-haspopup="menu"
            aria-expanded={userMenuOpen}
            className="flex items-center gap-2 p-1 rounded-lg hover:bg-[var(--accent)] transition-colors"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[var(--primary)] to-blue-600 text-white text-xs font-semibold">
              {initials}
            </div>
            <span className="hidden md:block text-sm font-medium text-[var(--foreground)] max-w-[120px] truncate">
              {user?.name || "Account"}
            </span>
            <svg className="hidden md:block text-[var(--muted-foreground)]" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          {/* Dropdown */}
          {userMenuOpen && (
            <div className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl overflow-hidden animate-[fadeIn_0.15s_ease-out]">
              {/* User info */}
              <div className="px-4 py-3 border-b border-[var(--border)]">
                <p className="text-sm font-semibold text-[var(--foreground)] truncate">{user?.name || "User"}</p>
                <p className="text-xs text-[var(--muted-foreground)] truncate mt-0.5">{user?.email || ""}</p>
              </div>

              {/* Menu items */}
              <div className="py-1">
                <button
                  onClick={() => { setUserMenuOpen(false); router.push("/settings"); }}
                  className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
                >
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  Settings
                </button>

                <div className="my-1 border-t border-[var(--border)]" />

                <button
                  onClick={async () => {
                    await fetch("/api/auth/logout", { method: "POST" });
                    window.location.href = "/auth";
                  }}
                  className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-[var(--danger-text)] hover:bg-[var(--destructive)]/10 transition-colors"
                >
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  Log out
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      </div>
    </header>
  );
}
