// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Transaction } from "@/types";

const nav = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn() }),
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./QuickAdd", () => ({ useQuickAdd: () => ({ openQuickAdd: vi.fn(), closeQuickAdd: vi.fn() }) }));

import { Header } from "./Header";
import { useStore } from "@/store";
import { searchPages } from "@/lib/header-search";

function tx(id: string, title: string, date: string): Transaction {
  return { id, title, amount: 100, type: "expense", category: "food", date, notes: "" };
}

beforeEach(() => {
  nav.push.mockReset();
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ user: { name: "Test User", email: "t@example.com" } }))) as typeof fetch;
  useStore.setState({
    transactions: [tx("t1", "Budget lunch", "2026-11-02"), tx("t2", "Budget snacks", "2026-11-01"), tx("t3", "Bus fare", "2026-10-01")],
  });
});

function setup() {
  render(<Header onMobileMenuToggle={() => {}} />);
  return screen.getByRole("combobox", { name: /search/i });
}

function activeOption(input: HTMLElement): HTMLElement | null {
  const id = input.getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
}

describe("Header search combobox", () => {
  it("is collapsed with no active option until there is a query", () => {
    const input = setup();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("lists pages then transactions in two labelled groups", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "budget");
    expect(input.getAttribute("aria-expanded")).toBe("true");

    const list = screen.getByRole("listbox", { name: "Search results" });
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    const groups = within(list).getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby"))).toEqual([
      "header-search-group-pages",
      "header-search-group-transactions",
    ]);

    const options = within(list).getAllByRole("option");
    const pageCount = searchPages("budget").flatMap((r) => r.locations).length;
    expect(pageCount).toBeGreaterThan(0);
    expect(options).toHaveLength(pageCount + 2);
    // Ids are one running sequence across both groups.
    expect(options.map((o) => o.id)).toEqual(options.map((_, i) => `header-search-option-${i}`));
    expect(within(groups[1]).getAllByRole("option").map((o) => o.textContent)).toEqual([
      expect.stringContaining("Budget lunch"),
      expect.stringContaining("Budget snacks"),
    ]);
  });

  it("ArrowDown/ArrowUp move through both groups and aria-activedescendant tracks aria-selected", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "budget");
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    const pageCount = searchPages("budget").flatMap((r) => r.locations).length;
    const pagesGroup = document.getElementById("header-search-group-pages")!.parentElement!;
    const txGroup = document.getElementById("header-search-group-transactions")!.parentElement!;

    const expectActive = (index: number) => {
      expect(input.getAttribute("aria-activedescendant")).toBe(`header-search-option-${index}`);
      const selected = options.filter((o) => o.getAttribute("aria-selected") === "true");
      expect(selected).toHaveLength(1);
      expect(selected[0]).toBe(options[index]);
      expect(activeOption(input)).toBe(options[index]);
      // Focus stays in the input: the combobox pattern moves a virtual cursor, not DOM focus.
      expect(document.activeElement).toBe(input);
    };

    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    await user.keyboard("{ArrowDown}");
    expectActive(0);
    expect(pagesGroup.contains(options[0])).toBe(true);

    // Walk to the last page option, then cross into the Transactions group.
    for (let i = 1; i < pageCount; i++) await user.keyboard("{ArrowDown}");
    expectActive(pageCount - 1);
    expect(pagesGroup.contains(options[pageCount - 1])).toBe(true);

    await user.keyboard("{ArrowDown}");
    expectActive(pageCount);
    expect(txGroup.contains(options[pageCount])).toBe(true);

    await user.keyboard("{ArrowDown}");
    expectActive(pageCount + 1);

    // Clamps at the end.
    await user.keyboard("{ArrowDown}");
    expectActive(pageCount + 1);

    // And back up across the boundary.
    await user.keyboard("{ArrowUp}");
    expectActive(pageCount);
    await user.keyboard("{ArrowUp}");
    expectActive(pageCount - 1);
    expect(pagesGroup.contains(options[pageCount - 1])).toBe(true);

    // Clamps at the start.
    for (let i = 0; i < pageCount + 2; i++) await user.keyboard("{ArrowUp}");
    expectActive(0);
  });

  it("Enter on an active transaction option navigates to the filtered transactions list", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "budget");
    const pageCount = searchPages("budget").flatMap((r) => r.locations).length;
    for (let i = 0; i < pageCount + 1; i++) await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(nav.push).toHaveBeenCalledWith("/transactions?search=Budget+lunch");
  });

  it("Enter on an active page option navigates to its path", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "theme");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(nav.push).toHaveBeenCalledWith("/settings");
  });

  it("typing resets the active option so a stale id is never referenced", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "budget");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).not.toBeNull();
    await user.type(input, "x");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("shows a status message and collapses when nothing matches", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "zzzzqq");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("status").textContent).toContain("No results");
    await user.keyboard("{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("transactions-only results start their ids at 0", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "bus fare");
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0].id).toBe("header-search-option-0");
    await user.keyboard("{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).toBe("header-search-option-0");
  });

  it("Escape closes the list and drops the active descendant", async () => {
    const user = userEvent.setup();
    const input = setup();
    await user.type(input, "budget");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });
});
