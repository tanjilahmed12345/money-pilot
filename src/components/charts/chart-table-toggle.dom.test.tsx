// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Transaction } from "@/types";
import { useStore } from "@/store";
import { getCurrentMonth } from "@/utils";
import { SpendingBreakdown } from "@/components/dashboard/SpendingBreakdown";
import { CashFlowTrend } from "@/components/dashboard/CashFlowTrend";
import { NetWorthChart } from "./NetWorthChart";

function tx(id: string, type: Transaction["type"], category: string, amount: number, date: string): Transaction {
  return { id, title: id, amount, type, category, date, notes: "" };
}

beforeEach(() => {
  const month = getCurrentMonth();
  useStore.setState({
    transactions: [
      tx("a", "expense", "cat-food", 300, `${month}-02`),
      tx("b", "expense", "cat-transport", 100, `${month}-03`),
      tx("c", "income", "cat-salary", 1000, `${month}-01`),
    ],
    netWorthSnapshots: [
      { month: "2026-09", assets: 5000, liabilities: 1000, netWorth: 4000 },
      { month: "2026-10", assets: 6000, liabilities: 900, netWorth: 5100 },
    ],
  });
});

async function toggleTable(name: RegExp | string = "Show data table") {
  const user = userEvent.setup();
  const button = screen.getByRole("button", { name });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  await user.click(button);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  return button;
}

describe("chart data table toggle", () => {
  it("SpendingBreakdown: toggles between the chart image and a category table", async () => {
    render(<SpendingBreakdown />);
    expect(screen.getByRole("img")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();

    await toggleTable();
    expect(screen.queryByRole("img")).toBeNull();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Category", "Spent", "Share"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole("rowheader").textContent).toBe("Food"); // largest first
    expect(rows[0].textContent).toContain("75.0%");
    expect(rows[1].textContent).toContain("Transport");
    // The centre "Total" overlay belongs to the chart and goes away with it.
    expect(screen.queryByText("Total")).toBeNull();
  });

  it("SpendingBreakdown: toggling back restores the chart and its total", async () => {
    render(<SpendingBreakdown />);
    const button = await toggleTable();
    const user = userEvent.setup();
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("img")).toBeTruthy();
    expect(screen.getByText("Total")).toBeTruthy();
  });

  it("SpendingBreakdown: no toggle in the empty state", () => {
    useStore.setState({ transactions: [] });
    render(<SpendingBreakdown />);
    expect(screen.queryByRole("button", { name: "Show data table" })).toBeNull();
  });

  it("CashFlowTrend: shows a Month / Income / Expense table", async () => {
    render(<CashFlowTrend />);
    await toggleTable();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Month", "Income", "Expense"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("1,000");
    expect(rows[0].textContent).toContain("400");
    // The legend and net summary stay outside the figure.
    expect(screen.getByText("Net this month")).toBeTruthy();
  });

  it("NetWorthChart: shows a Month / Net worth / Assets / Liabilities table", async () => {
    render(<NetWorthChart />);
    await toggleTable();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Month",
      "Net worth",
      "Assets",
      "Liabilities",
    ]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table.textContent).toContain("5,100");
  });

  it("NetWorthChart: renders nothing (so no toggle) with fewer than two snapshots", () => {
    useStore.setState({ netWorthSnapshots: [{ month: "2026-10", assets: 1, liabilities: 0, netWorth: 1 }] });
    render(<NetWorthChart />);
    expect(screen.queryByRole("button", { name: "Show data table" })).toBeNull();
  });
});
