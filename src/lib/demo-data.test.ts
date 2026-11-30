import { describe, it, expect } from "vitest";
import {
  DEMO_BUDGET_IDS_KEY,
  DEMO_GOAL_SUFFIX,
  DEMO_MONTHS,
  DEMO_NOTES,
  DEMO_NOTES_MARKERS,
  LEGACY_DEMO_NOTES,
  demoRangeStart,
  generateDemoData,
  isDemoGoal,
  isDemoTransaction,
  readDemoBudgetIds,
  remainingBudgetIds,
  selectDemoRows,
  writeDemoBudgetIds,
} from "./demo-data";
import {
  budgetSetSchema,
  savingsGoalCreateSchema,
  transactionCreateSchema,
  transactionImportSchema,
} from "./validation";
import { DEFAULT_CATEGORIES } from "./constants";
import { detectAnomalies } from "./anomaly";
import { getStats, getTotalExpense, getTotalIncome, getCategoryExpenses } from "@/utils";
import { parseLocalDate, toLocalDateString } from "@/utils/dates";
import type { Category, Transaction } from "@/types";

const TODAYS = ["2026-12-01", "2026-12-15", "2027-01-01", "2028-03-31", "2028-02-29", "2026-06-28", "2026-12-31"];

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("generateDemoData", () => {
  for (const today of TODAYS) {
    describe(`today = ${today}`, () => {
      const data = generateDemoData({ today, categories: DEFAULT_CATEGORIES });

      it("dates are real and inside [first day of the oldest month, today]", () => {
        const start = demoRangeStart(today);
        expect(data.transactions.length).toBeGreaterThan(0);
        for (const t of data.transactions) {
          expect(toLocalDateString(parseLocalDate(t.date))).toBe(t.date);
          expect(t.date >= start).toBe(true);
          expect(t.date <= today).toBe(true);
        }
      });

      it("every transaction passes the server create schema, and the batch the import schema", () => {
        for (const t of data.transactions) {
          const r = transactionCreateSchema.safeParse(t);
          expect(r.success, JSON.stringify(t)).toBe(true);
        }
        expect(transactionImportSchema.safeParse(data.transactions).success).toBe(true);
      });

      it("budgets and the goal pass the server schemas", () => {
        for (const b of data.budgets) {
          expect(budgetSetSchema.safeParse({ id: crypto.randomUUID(), ...b }).success).toBe(true);
        }
        const goal = savingsGoalCreateSchema.safeParse({ id: crypto.randomUUID(), ...data.goal });
        expect(goal.success).toBe(true);
      });

      it("every demo row is marked for removal", () => {
        expect(data.transactions.every(isDemoTransaction)).toBe(true);
        expect(isDemoGoal(data.goal)).toBe(true);
      });

      it("ids are unique", () => {
        expect(new Set(data.transactions.map((t) => t.id)).size).toBe(data.transactions.length);
      });
    });
  }

  it("spans three months with salary, rent and the named merchants on a normal date", () => {
    const { transactions } = generateDemoData({ today: "2026-12-28", categories: DEFAULT_CATEGORIES });
    const months = new Set(transactions.map((t) => t.date.slice(0, 7)));
    expect([...months].sort()).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(months.size).toBe(DEMO_MONTHS);
    const titles = transactions.map((t) => t.title).join("|");
    for (const word of ["Salary", "rent", "Shwapno", "Agora", "Pathao", "Uber", "bKash", "DESCO", "Titas", "recharge", "Foodpanda"]) {
      expect(titles).toContain(word);
    }
    expect(transactions.filter((t) => t.type === "income")).toHaveLength(3);
    expect(transactions.some((t) => t.type === "transfer")).toBe(true);
  });

  it("never dates a row after today (early in the month)", () => {
    const { transactions } = generateDemoData({ today: "2026-12-02", categories: DEFAULT_CATEGORIES });
    expect(transactions.every((t) => t.date <= "2026-12-02")).toBe(true);
    expect(transactions.filter((t) => t.date.startsWith("2026-12"))).toHaveLength(1); // salary only
  });

  it("is deterministic apart from ids", () => {
    let n = 0;
    const newId = () => `id-${n++}`;
    const a = generateDemoData({ today: "2026-12-10", categories: DEFAULT_CATEGORIES, newId });
    n = 0;
    const b = generateDemoData({ today: "2026-12-10", categories: DEFAULT_CATEGORIES, newId });
    expect(a).toEqual(b);
  });

  it("uses positive amounts below the schema maximum", () => {
    const { transactions } = generateDemoData({ today: "2026-12-28", categories: DEFAULT_CATEGORIES });
    for (const t of transactions) {
      expect(t.amount).toBeGreaterThan(0);
      expect(Number.isInteger(t.amount)).toBe(true);
    }
  });

  it("creates two budgets for the current month and one savings goal", () => {
    const { budgets, goal } = generateDemoData({ today: "2026-12-10", categories: DEFAULT_CATEGORIES });
    expect(budgets).toHaveLength(2);
    expect(budgets.every((b) => b.month === "2026-12")).toBe(true);
    expect(budgets.map((b) => b.category).sort()).toEqual(["cat-food", "overall"]);
    expect(goal.savedAmount).toBeLessThan(goal.targetAmount);
    expect(goal.deadline > "2026-12-10").toBe(true);
    expect(goal.name.endsWith(DEMO_GOAL_SUFFIX)).toBe(true);
  });

  it("skips budgets the user already has for that month (never overwrites)", () => {
    const { budgets } = generateDemoData({
      today: "2026-12-10",
      categories: DEFAULT_CATEGORIES,
      existingBudgets: [{ category: "overall", month: "2026-12" }],
    });
    expect(budgets.map((b) => b.category)).toEqual(["cat-food"]);
    const none = generateDemoData({
      today: "2026-12-10",
      categories: DEFAULT_CATEGORIES,
      existingBudgets: [
        { category: "overall", month: "2026-12" },
        { category: "cat-food", month: "2026-12" },
      ],
    });
    expect(none.budgets).toEqual([]);
    // A budget in another month does not block the demo budget.
    const other = generateDemoData({
      today: "2026-12-10",
      categories: DEFAULT_CATEGORIES,
      existingBudgets: [{ category: "overall", month: "2026-11" }],
    });
    expect(other.budgets).toHaveLength(2);
  });

  it("maps to the user's categories when defaults were renamed, deleted or replaced", () => {
    const custom: Category[] = [
      { id: "uuid-1", name: "food", color: "#000000", icon: "x" },
      { id: "uuid-2", name: "Others", color: "#000000", icon: "x" },
    ];
    const { transactions, budgets } = generateDemoData({ today: "2026-12-28", categories: custom });
    const allowed = new Set(custom.map((c) => c.id));
    expect(transactions.every((t) => allowed.has(t.category))).toBe(true);
    expect(transactions.find((t) => t.title.includes("Shwapno"))?.category).toBe("uuid-1");
    expect(transactions.find((t) => t.title.includes("Salary"))?.category).toBe("uuid-2");
    expect(budgets.find((b) => b.category !== "overall")?.category).toBe("uuid-1");
  });

  it("still produces valid rows when the user has no categories at all", () => {
    const { transactions } = generateDemoData({ today: "2026-12-28", categories: [] });
    expect(transactionImportSchema.safeParse(transactions).success).toBe(true);
  });

  it("rejects an invalid today", () => {
    expect(() => generateDemoData({ today: "nope", categories: [] })).toThrow(RangeError);
  });
});

describe("demo data feeds analytics, anomalies and reports without errors", () => {
  const now = new Date(2026, 11, 28); // 28 Dec 2026, local
  const { transactions } = generateDemoData({ today: "2026-12-28", categories: DEFAULT_CATEGORIES });

  it("anomaly detection runs", () => {
    expect(() => detectAnomalies(transactions, DEFAULT_CATEGORIES, now)).not.toThrow();
    expect(Array.isArray(detectAnomalies(transactions, DEFAULT_CATEGORIES, now))).toBe(true);
  });

  it("totals and stats are finite, with income and expense present", () => {
    const income = getTotalIncome(transactions);
    const expense = getTotalExpense(transactions);
    expect(income).toBeGreaterThan(0);
    expect(expense).toBeGreaterThan(0);
    expect(expense).toBeLessThan(income); // a healthy savings rate for a demo
    const stats = getStats(transactions);
    expect(Number.isFinite(stats.avgDailySpend)).toBe(true);
    const byCategory = getCategoryExpenses(transactions);
    expect(Object.keys(byCategory).length).toBeGreaterThan(3);
    expect(Object.values(byCategory).every((v) => Number.isFinite(v) && v > 0)).toBe(true);
  });

  it("works for a user whose only data is the first-of-month salary", () => {
    const early = generateDemoData({ today: "2026-12-01", categories: DEFAULT_CATEGORIES }).transactions;
    expect(() => detectAnomalies(early, DEFAULT_CATEGORIES, new Date(2026, 11, 1))).not.toThrow();
  });
});

describe("demo row detection and removal selection", () => {
  const own: Transaction[] = [
    { id: "t-own-1", title: "Lunch", amount: 200, type: "expense", category: "cat-food", date: "2026-12-01", notes: "" },
    { id: "t-own-2", title: "Gift", amount: 900, type: "expense", category: "cat-others", date: "2026-12-02", notes: "Demo data for my presentation" },
    { id: "t-own-3", title: "Salary", amount: 9000, type: "income", category: "cat-salary", date: "2026-12-03", notes: "demo" },
    { id: "t-own-4", title: "Taxi", amount: 90, type: "expense", category: "cat-transport", date: "2026-12-03", notes: "Salary notes (Lend & Borrow)" },
  ];
  const demo = generateDemoData({ today: "2026-12-28", categories: DEFAULT_CATEGORIES });

  it("isDemoTransaction matches only the exact marker", () => {
    expect(isDemoTransaction({ notes: DEMO_NOTES })).toBe(true);
    expect(isDemoTransaction({ notes: `  ${DEMO_NOTES} ` })).toBe(true);
    for (const t of own) expect(isDemoTransaction(t)).toBe(false);
    expect(isDemoTransaction({ notes: "" })).toBe(false);
    expect(isDemoTransaction({ notes: undefined })).toBe(false);
    expect(isDemoTransaction({ notes: null })).toBe(false);
    expect(isDemoTransaction({ notes: "demo data" })).toBe(false);
  });

  it("isDemoGoal matches only the suffix", () => {
    expect(isDemoGoal({ name: `Trip${DEMO_GOAL_SUFFIX}` })).toBe(true);
    expect(isDemoGoal({ name: "Trip" })).toBe(false);
    expect(isDemoGoal({ name: "(Demo) Trip" })).toBe(false);
    expect(isDemoGoal({ name: undefined })).toBe(false);
  });

  it("selects only demo rows from a mix of own and demo data", () => {
    const state = {
      transactions: [...own, ...demo.transactions],
      savingsGoals: [
        { id: "g-own", name: "New laptop" },
        { id: "g-demo", name: demo.goal.name },
      ],
      budgets: [{ id: "b-own" }, { id: "b-demo-1" }, { id: "b-demo-2" }],
    };
    const sel = selectDemoRows(state, ["b-demo-1", "b-demo-2", "b-gone"]);
    expect(sel.transactionIds.sort()).toEqual(demo.transactions.map((t) => t.id).sort());
    expect(sel.transactionIds).not.toContain("t-own-1");
    expect(sel.transactionIds).not.toContain("t-own-2");
    expect(sel.goalIds).toEqual(["g-demo"]);
    expect(sel.budgetIds).toEqual(["b-demo-1", "b-demo-2"]); // b-gone no longer exists, b-own not tracked
    expect(sel.total).toBe(demo.transactions.length + 3);
  });

  it("selects nothing when there is no demo data (banner stays hidden)", () => {
    const sel = selectDemoRows(
      { transactions: own, savingsGoals: [{ id: "g", name: "Car" }], budgets: [{ id: "b" }] },
      []
    );
    expect(sel).toEqual({ transactionIds: [], goalIds: [], budgetIds: [], total: 0 });
  });

  it("a remembered id never selects a budget that is not in the current user's rows", () => {
    const sel = selectDemoRows({ transactions: [], savingsGoals: [], budgets: [{ id: "b-own" }] }, ["someone-else"]);
    expect(sel.budgetIds).toEqual([]);
  });

  it("the marker is the new text, and the legacy 'Demo data' marker is still recognised", () => {
    expect(DEMO_NOTES).toBe("Demo data (MoneyPilot sample)");
    expect(LEGACY_DEMO_NOTES).toBe("Demo data");
    const legacy = { id: "t-legacy", notes: LEGACY_DEMO_NOTES };
    const current = { id: "t-current", notes: DEMO_NOTES };
    const lookalike = { id: "t-look", notes: "Demo data (my sample)" };
    const sel = selectDemoRows({ transactions: [legacy, current, lookalike], savingsGoals: [], budgets: [] }, []);
    expect(sel.transactionIds).toEqual(["t-legacy", "t-current"]);
    // Removal and the server's delete filter use the same list of markers.
    expect([...DEMO_NOTES_MARKERS]).toEqual([DEMO_NOTES, LEGACY_DEMO_NOTES]);
  });

  it("generated transactions carry the new marker, not the legacy one", () => {
    expect(demo.transactions.every((t) => t.notes === DEMO_NOTES)).toBe(true);
  });
});

describe("remembered demo budget ids", () => {
  it("remainingBudgetIds drops only the ids the server removed", () => {
    expect(remainingBudgetIds(["a", "b", "c"], ["b"])).toEqual(["a", "c"]);
    expect(remainingBudgetIds(["a"], [])).toEqual(["a"]); // a failed removal reports nothing removed
    expect(remainingBudgetIds([], ["x"])).toEqual([]);
  });

  it("round-trips through storage and clears the key when empty", () => {
    const s = memoryStorage();
    expect(readDemoBudgetIds(s)).toEqual([]);
    writeDemoBudgetIds(["a", "b"], s);
    expect(readDemoBudgetIds(s)).toEqual(["a", "b"]);
    writeDemoBudgetIds([], s);
    expect(s.getItem(DEMO_BUDGET_IDS_KEY)).toBeNull();
  });

  it("tolerates corrupt, wrong-shaped and throwing storage", () => {
    expect(readDemoBudgetIds(memoryStorage({ [DEMO_BUDGET_IDS_KEY]: "{not json" }))).toEqual([]);
    expect(readDemoBudgetIds(memoryStorage({ [DEMO_BUDGET_IDS_KEY]: '{"a":1}' }))).toEqual([]);
    expect(readDemoBudgetIds(memoryStorage({ [DEMO_BUDGET_IDS_KEY]: '["a",1,null,"b"]' }))).toEqual(["a", "b"]);
    const boom = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readDemoBudgetIds(boom)).toEqual([]);
    expect(() => writeDemoBudgetIds(["a"], boom)).not.toThrow();
    expect(() => writeDemoBudgetIds([], boom)).not.toThrow();
    expect(readDemoBudgetIds(null)).toEqual([]);
    expect(() => writeDemoBudgetIds(["a"], null)).not.toThrow();
  });
});
