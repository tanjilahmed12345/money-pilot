/**
 * Category-in-use guard (T30). Pure: counts what references a category and plans the "move to
 * another category and delete" change, so the UI, the store and the tests share one rule.
 *
 * Transactions (lend/borrow-paired ones included: they are regular transactions), recurring items,
 * budgets and savings goals reference a category by id (a plain string, no foreign key), so
 * deleting a used category would leave them pointing at nothing.
 */
import type { Budget, Category, RecurringTransaction, SavingsGoal, Transaction } from "@/types";

export interface CategoryUsage {
  transactions: number;
  budgets: number;
  recurring: number;
  goals: number;
  total: number;
}

export interface CategoryRefs {
  transactions: readonly Pick<Transaction, "category">[];
  budgets: readonly Pick<Budget, "category">[];
  recurringTransactions: readonly Pick<RecurringTransaction, "category">[];
  /** Savings goals link a category through `goal.category` (null or absent = unlinked). */
  savingsGoals: readonly Pick<SavingsGoal, "category">[];
}

/** How many transactions, budgets, recurring items and savings goals reference `categoryId`. */
export function countCategoryUsage(refs: CategoryRefs, categoryId: string): CategoryUsage {
  return countUsageOfAny(refs, new Set([categoryId]));
}

/** Same count across several categories at once (reset categories removes all custom ones). */
export function countUsageOfAny(refs: CategoryRefs, categoryIds: ReadonlySet<string>): CategoryUsage {
  let transactions = 0;
  let budgets = 0;
  let recurring = 0;
  let goals = 0;
  for (const t of refs.transactions) if (categoryIds.has(t.category)) transactions++;
  for (const b of refs.budgets) if (categoryIds.has(b.category)) budgets++;
  for (const r of refs.recurringTransactions) if (categoryIds.has(r.category)) recurring++;
  for (const g of refs.savingsGoals) if (g.category != null && categoryIds.has(g.category)) goals++;
  return { transactions, budgets, recurring, goals, total: transactions + budgets + recurring + goals };
}

/** Plain-English summary, e.g. "12 transactions, 1 budget, 2 recurring items and 1 goal". */
export function describeUsage(u: CategoryUsage): string {
  const parts: string[] = [];
  if (u.transactions > 0) parts.push(`${u.transactions} transaction${u.transactions === 1 ? "" : "s"}`);
  if (u.budgets > 0) parts.push(`${u.budgets} budget${u.budgets === 1 ? "" : "s"}`);
  if (u.recurring > 0) parts.push(`${u.recurring} recurring item${u.recurring === 1 ? "" : "s"}`);
  if (u.goals > 0) parts.push(`${u.goals} goal${u.goals === 1 ? "" : "s"}`);
  if (parts.length <= 1) return parts[0] ?? "nothing";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The last remaining category can never be deleted. */
export const isLastCategory = (categories: readonly Pick<Category, "id">[]): boolean => categories.length <= 1;

/**
 * The category rows move to: "Others" when it exists and is not the one being deleted, else the
 * first other category. Null when there is no other category (the last one cannot go).
 */
export function pickReassignTarget(categories: readonly Category[], deletingId: string): Category | null {
  const others = categories.filter((c) => c.id !== deletingId);
  return others.find((c) => c.name.trim().toLowerCase() === "others") ?? others[0] ?? null;
}

export type DeleteCategoryDecision =
  | { action: "blocked-last" }
  | { action: "delete" } // unused: delete directly (undoable)
  | { action: "reassign"; usage: CategoryUsage; target: Category };

/** What deleting `categoryId` should do. */
export function decideCategoryDelete(
  categories: readonly Category[],
  refs: CategoryRefs,
  categoryId: string
): DeleteCategoryDecision {
  if (isLastCategory(categories)) return { action: "blocked-last" };
  const usage = countCategoryUsage(refs, categoryId);
  if (usage.total === 0) return { action: "delete" };
  const target = pickReassignTarget(categories, categoryId);
  return target ? { action: "reassign", usage, target } : { action: "blocked-last" };
}

export interface ReassignPlan {
  /** Budgets that change category (the target has no budget for that month). */
  moveBudgetIds: string[];
  /** Budgets removed because the target already has one for the same month (the target's wins). */
  dropBudgetIds: string[];
}

/**
 * Budgets are unique per (category, month), so moving one onto a month the target already budgets
 * would collide. The target's own budget wins and the moved one is dropped. Mirrors the server.
 */
export function planBudgetReassign(
  budgets: readonly Pick<Budget, "id" | "category" | "month">[],
  fromId: string,
  toId: string
): ReassignPlan {
  const targetMonths = new Set(budgets.filter((b) => b.category === toId).map((b) => b.month));
  const moveBudgetIds: string[] = [];
  const dropBudgetIds: string[] = [];
  const seen = new Set<string>();
  for (const b of budgets) {
    if (b.category !== fromId) continue;
    if (targetMonths.has(b.month) || seen.has(b.month)) dropBudgetIds.push(b.id);
    else {
      moveBudgetIds.push(b.id);
      seen.add(b.month);
    }
  }
  return { moveBudgetIds, dropBudgetIds };
}
