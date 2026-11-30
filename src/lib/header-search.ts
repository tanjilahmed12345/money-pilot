/**
 * Pure model behind the header search combobox (kept free of React so it is unit-testable):
 * the static page index, the page matcher, and the flat option layout that drives both the rendered
 * option ids and `aria-activedescendant`. Pages come first, then transactions; one running index
 * (0..count-1) spans both groups.
 */

export interface SearchEntry {
  label: string;
  page: string;
  href: string;
}

export const SEARCH_INDEX: readonly SearchEntry[] = [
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

export interface PageSearchResult {
  label: string;
  locations: { page: string; href: string }[];
}

/** Max distinct page labels shown. */
export const MAX_PAGE_RESULTS = 8;

/** Pages/settings matching `query` (label or page name), grouped by label, at most 8 labels. */
export function searchPages(query: string, index: readonly SearchEntry[] = SEARCH_INDEX): PageSearchResult[] {
  if (!query.trim()) return [];
  const q = query.toLowerCase();
  const matches = index.filter(
    (item) => item.label.toLowerCase().includes(q) || item.page.toLowerCase().includes(q)
  );
  const seen = new Map<string, PageSearchResult>();
  for (const m of matches) {
    if (!seen.has(m.label)) seen.set(m.label, { label: m.label, locations: [] });
    const entry = seen.get(m.label)!;
    if (!entry.locations.some((l) => l.href === m.href)) {
      entry.locations.push({ page: m.page, href: m.href });
    }
  }
  return Array.from(seen.values()).slice(0, MAX_PAGE_RESULTS);
}

export interface SearchLayout {
  /** One entry per page option, in display order (a label with several locations yields several). */
  pageItems: { label: string; page: string; href: string }[];
  /** Every option, pages then transactions; the position is the option's index. */
  flatItems: { href: string }[];
  /** Index of the first transaction option (equals pageItems.length). */
  transactionOffset: number;
  count: number;
}

export function layoutSearchResults<T>(
  pages: readonly PageSearchResult[],
  transactions: readonly T[],
  transactionHref: (t: T) => string
): SearchLayout {
  const pageItems = pages.flatMap((r) => r.locations.map((loc) => ({ label: r.label, ...loc })));
  const flatItems = [
    ...pageItems.map((p) => ({ href: p.href })),
    ...transactions.map((t) => ({ href: transactionHref(t) })),
  ];
  return { pageItems, flatItems, transactionOffset: pageItems.length, count: flatItems.length };
}

/** DOM id of the option at `index` (referenced by aria-activedescendant). */
export function searchOptionId(index: number): string {
  return `header-search-option-${index}`;
}

/** Next active option after ArrowDown / ArrowUp: clamps at both ends (no wrap); -1 means none. */
export function moveActiveIndex(current: number, direction: "down" | "up", count: number): number {
  if (count <= 0) return -1;
  if (direction === "down") return Math.min(current + 1, count - 1);
  return Math.max(current - 1, 0);
}
