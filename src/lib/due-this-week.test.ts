import { describe, expect, it } from "vitest";
import type { LendBorrowTransaction, RecurringTransaction } from "@/types";
import { dueLabel, selectDueRecurring, selectUnsettledBalances } from "./due-this-week";

const TODAY = "2026-12-01";

function rec(over: Partial<RecurringTransaction> & { id: string }): RecurringTransaction {
  return {
    title: over.id,
    amount: 100,
    type: "expense",
    category: "cat-bills",
    notes: "",
    frequency: "monthly",
    ...over,
  };
}

function lb(person: string, type: "lent" | "borrowed", amount: number, id = `${person}-${type}-${amount}`): LendBorrowTransaction {
  return { id, person, type, amount, method: "Cash", date: TODAY, note: "" };
}

describe("selectDueRecurring", () => {
  it("keeps items due today through day 7 and drops day 8 and later", () => {
    const out = selectDueRecurring(
      [
        rec({ id: "today", nextDueDate: "2026-12-01" }),
        rec({ id: "day7", nextDueDate: "2026-12-08" }),
        rec({ id: "day8", nextDueDate: "2026-12-09" }),
        rec({ id: "far", nextDueDate: "2027-03-01" }),
      ],
      TODAY
    );
    expect(out.map((r) => r.id)).toEqual(["today", "day7"]);
    expect(out.map((r) => r.daysUntil)).toEqual([0, 7]);
  });

  it("crosses a month and year boundary with local dates", () => {
    const out = selectDueRecurring([rec({ id: "ny", nextDueDate: "2027-01-03" })], "2026-12-30");
    expect(out).toHaveLength(1);
    expect(out[0].daysUntil).toBe(4);
  });

  it("skips paused items", () => {
    expect(selectDueRecurring([rec({ id: "p", nextDueDate: TODAY, paused: true })], TODAY)).toEqual([]);
  });

  it("keeps overdue items, flagged, ahead of upcoming ones", () => {
    const out = selectDueRecurring(
      [rec({ id: "soon", nextDueDate: "2026-12-03" }), rec({ id: "late", nextDueDate: "2026-11-28" })],
      TODAY
    );
    expect(out.map((r) => r.id)).toEqual(["late", "soon"]);
    expect(out[0]).toMatchObject({ overdue: true, daysUntil: -3 });
    expect(out[1].overdue).toBe(false);
  });

  it("sorts by date then title", () => {
    const out = selectDueRecurring(
      [
        rec({ id: "b", title: "Wifi", nextDueDate: "2026-12-05" }),
        rec({ id: "a", title: "Rent", nextDueDate: "2026-12-05" }),
        rec({ id: "c", title: "Gym", nextDueDate: "2026-12-02" }),
      ],
      TODAY
    );
    expect(out.map((r) => r.title)).toEqual(["Gym", "Rent", "Wifi"]);
  });

  it("rolls forward from the start date when nextDueDate is missing or malformed", () => {
    const out = selectDueRecurring(
      [
        rec({ id: "no-next", frequency: "weekly", startDate: "2026-11-24" }), // next: 2026-12-01 (today)
        rec({ id: "bad-next", frequency: "monthly", startDate: "2026-10-05", nextDueDate: "05/12/2026" }), // next: 2026-12-05
        rec({ id: "later", frequency: "monthly", startDate: "2026-10-20" }), // next: 2026-12-20, outside
      ],
      TODAY
    );
    expect(out.map((r) => r.id)).toEqual(["no-next", "bad-next"]);
    expect(out.map((r) => r.dueDate)).toEqual(["2026-12-01", "2026-12-05"]);
  });

  it("returns nothing for an invalid today and for no items", () => {
    expect(selectDueRecurring([rec({ id: "x", nextDueDate: TODAY })], "not-a-date")).toEqual([]);
    expect(selectDueRecurring([], TODAY)).toEqual([]);
  });

  it("honours a custom window", () => {
    const items = [rec({ id: "d3", nextDueDate: "2026-12-04" })];
    expect(selectDueRecurring(items, TODAY, 2)).toEqual([]);
    expect(selectDueRecurring(items, TODAY, 3)).toHaveLength(1);
  });
});

describe("selectUnsettledBalances", () => {
  it("nets lent and borrowed per person and signs by direction", () => {
    const out = selectUnsettledBalances([
      lb("Rahim", "lent", 1000),
      lb("Rahim", "borrowed", 400),
      lb("Karim", "borrowed", 250),
    ]);
    expect(out).toEqual([
      { name: "Rahim", net: 600 },
      { name: "Karim", net: -250 },
    ]);
  });

  it("drops settled people, including float noise (0.1 + 0.2 vs 0.3)", () => {
    const out = selectUnsettledBalances([
      lb("Ana", "lent", 0.1, "1"),
      lb("Ana", "lent", 0.2, "2"),
      lb("Ana", "borrowed", 0.3, "3"),
      lb("Bo", "lent", 50, "4"),
      lb("Bo", "borrowed", 50, "5"),
    ]);
    expect(out).toEqual([]);
  });

  it("matches people case-insensitively and trimmed, keeping the latest casing", () => {
    const out = selectUnsettledBalances([lb("rahim", "lent", 100, "1"), lb(" Rahim ", "lent", 50, "2")]);
    expect(out).toHaveLength(1);
    expect(out[0].net).toBe(150);
    expect(out[0].name).toBe(" Rahim ");
  });

  it("orders by absolute balance, largest first", () => {
    const out = selectUnsettledBalances([lb("A", "lent", 10), lb("B", "borrowed", 300), lb("C", "lent", 120)]);
    expect(out.map((p) => p.name)).toEqual(["B", "C", "A"]);
  });

  it("is empty for no entries", () => {
    expect(selectUnsettledBalances([])).toEqual([]);
  });
});

describe("dueLabel", () => {
  it("reads naturally", () => {
    expect(dueLabel(0)).toBe("Today");
    expect(dueLabel(1)).toBe("Tomorrow");
    expect(dueLabel(5)).toBe("In 5 days");
    expect(dueLabel(-1)).toBe("1 day overdue");
    expect(dueLabel(-4)).toBe("4 days overdue");
  });
});
