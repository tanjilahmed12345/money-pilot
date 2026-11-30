import { describe, expect, it } from "vitest";
import type { Category } from "@/types";
import {
  countCategoryUsage,
  countUsageOfAny,
  decideCategoryDelete,
  describeUsage,
  isLastCategory,
  pickReassignTarget,
  planBudgetReassign,
} from "./category-usage";

const cat = (id: string, name = id): Category => ({ id, name, color: "#000", icon: "x" });
const refs = (over: Partial<Parameters<typeof countCategoryUsage>[0]> = {}) => ({
  transactions: [],
  budgets: [],
  recurringTransactions: [],
  ...over,
});

describe("countCategoryUsage", () => {
  it("counts transactions, budgets and recurring items that reference the category", () => {
    const u = countCategoryUsage(
      refs({
        transactions: [{ category: "a" }, { category: "a" }, { category: "b" }],
        budgets: [{ category: "a" }, { category: "overall" }],
        recurringTransactions: [{ category: "a" }, { category: "b" }],
      }),
      "a"
    );
    expect(u).toEqual({ transactions: 2, budgets: 1, recurring: 1, total: 4 });
  });

  it("is zero when nothing references it", () => {
    expect(countCategoryUsage(refs({ transactions: [{ category: "b" }] }), "a").total).toBe(0);
  });

  it("counts across several categories", () => {
    const u = countUsageOfAny(
      refs({ transactions: [{ category: "a" }, { category: "b" }, { category: "c" }] }),
      new Set(["a", "c"])
    );
    expect(u.transactions).toBe(2);
  });
});

describe("describeUsage", () => {
  it("pluralises and joins", () => {
    expect(describeUsage({ transactions: 12, budgets: 1, recurring: 2, total: 15 })).toBe(
      "12 transactions, 1 budget and 2 recurring items"
    );
    expect(describeUsage({ transactions: 1, budgets: 0, recurring: 0, total: 1 })).toBe("1 transaction");
    expect(describeUsage({ transactions: 0, budgets: 0, recurring: 1, total: 1 })).toBe("1 recurring item");
    expect(describeUsage({ transactions: 3, budgets: 0, recurring: 1, total: 4 })).toBe("3 transactions and 1 recurring item");
  });
});

describe("pickReassignTarget", () => {
  it("prefers Others (case-insensitive) when it is not the one being deleted", () => {
    const cats = [cat("a", "Food"), cat("o", " others "), cat("b", "Bills")];
    expect(pickReassignTarget(cats, "a")?.id).toBe("o");
  });

  it("falls back to the first other category, including when deleting Others itself", () => {
    const cats = [cat("o", "Others"), cat("a", "Food"), cat("b", "Bills")];
    expect(pickReassignTarget(cats, "o")?.id).toBe("a");
    expect(pickReassignTarget([cat("a", "Food"), cat("b", "Bills")], "a")?.id).toBe("b");
  });

  it("is null when there is no other category", () => {
    expect(pickReassignTarget([cat("a")], "a")).toBeNull();
  });
});

describe("decideCategoryDelete (category guard)", () => {
  const cats = [cat("a", "Food"), cat("o", "Others")];

  it("blocks deleting the last remaining category, used or not", () => {
    expect(isLastCategory([cat("a")])).toBe(true);
    expect(decideCategoryDelete([cat("a")], refs(), "a")).toEqual({ action: "blocked-last" });
    expect(decideCategoryDelete([cat("a")], refs({ transactions: [{ category: "a" }] }), "a")).toEqual({
      action: "blocked-last",
    });
  });

  it("deletes an unused category directly", () => {
    expect(decideCategoryDelete(cats, refs({ transactions: [{ category: "o" }] }), "a")).toEqual({ action: "delete" });
  });

  it("requires a decision when anything references it, with the count and the Others target", () => {
    const d = decideCategoryDelete(cats, refs({ budgets: [{ category: "a" }], recurringTransactions: [{ category: "a" }] }), "a");
    expect(d).toMatchObject({ action: "reassign", usage: { budgets: 1, recurring: 1, total: 2 }, target: { id: "o" } });
  });

  it("a single budget reference is enough to guard", () => {
    expect(decideCategoryDelete(cats, refs({ budgets: [{ category: "a" }] }), "a").action).toBe("reassign");
  });
});

describe("planBudgetReassign", () => {
  const b = (id: string, category: string, month: string) => ({ id, category, month });

  it("moves budgets for months the target lacks and drops those it already has", () => {
    const plan = planBudgetReassign(
      [b("1", "a", "2026-03"), b("2", "a", "2026-04"), b("3", "o", "2026-04"), b("4", "x", "2026-03")],
      "a",
      "o"
    );
    expect(plan).toEqual({ moveBudgetIds: ["1"], dropBudgetIds: ["2"] });
  });

  it("ignores other categories and handles none", () => {
    expect(planBudgetReassign([b("4", "x", "2026-03")], "a", "o")).toEqual({ moveBudgetIds: [], dropBudgetIds: [] });
  });
});
