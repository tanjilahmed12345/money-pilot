import { describe, expect, it } from "vitest";
import {
  layoutSearchResults,
  MAX_PAGE_RESULTS,
  moveActiveIndex,
  searchOptionId,
  searchPages,
  type SearchEntry,
} from "./header-search";

const INDEX: SearchEntry[] = [
  { label: "Total Balance", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Monthly Income", page: "Dashboard", href: "/dashboard#stat-cards" },
  { label: "Theme", page: "Settings", href: "/settings#appearance" },
  { label: "Currency", page: "Settings", href: "/settings#appearance" },
  { label: "Budget", page: "Budget", href: "/budget" },
  { label: "Budget", page: "Settings", href: "/settings#budget" },
  { label: "Budget", page: "Settings", href: "/settings#budget" }, // exact duplicate location
];

describe("searchPages", () => {
  it("returns nothing for an empty or blank query", () => {
    expect(searchPages("", INDEX)).toEqual([]);
    expect(searchPages("   ", INDEX)).toEqual([]);
  });

  it("matches the label or the page name, case-insensitively", () => {
    expect(searchPages("THEME", INDEX).map((r) => r.label)).toEqual(["Theme"]);
    expect(searchPages("settings", INDEX).map((r) => r.label)).toEqual(["Theme", "Currency", "Budget"]);
  });

  it("groups locations by label and drops duplicate hrefs", () => {
    const [budget] = searchPages("budget", INDEX);
    expect(budget.label).toBe("Budget");
    expect(budget.locations).toEqual([
      { page: "Budget", href: "/budget" },
      { page: "Settings", href: "/settings#budget" },
    ]);
  });

  it("caps the number of distinct labels", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ label: `Item ${i}`, page: "P", href: `/p#${i}` }));
    expect(searchPages("item", many)).toHaveLength(MAX_PAGE_RESULTS);
  });
});

describe("layoutSearchResults", () => {
  const pages = searchPages("budget", INDEX); // one label, two locations
  const txs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const href = (t: { id: string }) => `/transactions?highlight=${t.id}`;

  it("lays pages first, then transactions, on one running index", () => {
    const layout = layoutSearchResults(pages, txs, href);
    expect(layout.pageItems.map((p) => p.href)).toEqual(["/budget", "/settings#budget"]);
    expect(layout.transactionOffset).toBe(2);
    expect(layout.count).toBe(5);
    expect(layout.flatItems.map((i) => i.href)).toEqual([
      "/budget",
      "/settings#budget",
      "/transactions?highlight=a",
      "/transactions?highlight=b",
      "/transactions?highlight=c",
    ]);
  });

  it("starts transactions at index 0 when there are no page matches", () => {
    const layout = layoutSearchResults([], txs, href);
    expect(layout.transactionOffset).toBe(0);
    expect(layout.flatItems[0].href).toBe("/transactions?highlight=a");
    expect(layout.count).toBe(3);
  });

  it("handles pages only and nothing at all", () => {
    expect(layoutSearchResults(pages, [], href).count).toBe(2);
    expect(layoutSearchResults([], [], href)).toEqual({ pageItems: [], flatItems: [], transactionOffset: 0, count: 0 });
  });
});

describe("moveActiveIndex", () => {
  it("moves down from none to the first option and stops at the last", () => {
    expect(moveActiveIndex(-1, "down", 3)).toBe(0);
    expect(moveActiveIndex(1, "down", 3)).toBe(2);
    expect(moveActiveIndex(2, "down", 3)).toBe(2);
  });

  it("moves up and stops at the first option (ArrowUp from none lands on 0)", () => {
    expect(moveActiveIndex(2, "up", 3)).toBe(1);
    expect(moveActiveIndex(0, "up", 3)).toBe(0);
    expect(moveActiveIndex(-1, "up", 3)).toBe(0);
  });

  it("stays on none when there are no options", () => {
    expect(moveActiveIndex(-1, "down", 0)).toBe(-1);
    expect(moveActiveIndex(0, "up", 0)).toBe(-1);
  });
});

describe("searchOptionId", () => {
  it("builds the id that aria-activedescendant points at", () => {
    expect(searchOptionId(0)).toBe("header-search-option-0");
    expect(searchOptionId(7)).toBe("header-search-option-7");
  });
});
