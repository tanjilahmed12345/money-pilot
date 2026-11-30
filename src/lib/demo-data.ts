/**
 * Demo data (T31): a Bangladesh-flavoured sample set (amounts in ৳) that lets a new user see the
 * dashboard, analytics, reports and anomaly detection with real-looking numbers.
 *
 * Everything here is pure (no store, no network, no DOM) so the generator, the demo-row
 * detection and the removal selection can be unit-tested.
 *
 * How demo rows are recognised (so Remove can never touch the user's own data):
 * - Transactions: `notes` is exactly `DEMO_NOTES` (or the legacy marker; data-based, survives a reload).
 * - Savings goal: the name ends with `DEMO_GOAL_SUFFIX` (data-based).
 * - Budgets have no name or notes column, so the ids created by "Load demo data" are remembered in
 *   localStorage (`DEMO_BUDGET_IDS_KEY`). Budgets are only ever created for a (category, month)
 *   the user has no budget for, and removal only deletes remembered ids that still exist.
 */
import type { Budget, Category, SavingsGoal, Transaction } from "@/types";
import { addMonthsClamped, addMonthsToKey, monthKey, parseLocalDate, todayLocal } from "@/utils/dates";

/** Exact `notes` value of every demo transaction. */
export const DEMO_NOTES = "Demo data (MoneyPilot sample)";
/** Marker written by the first version of the feature; still recognised for detection and removal. */
export const LEGACY_DEMO_NOTES = "Demo data";
/** Every `notes` value that marks a demo transaction (detection, removal selection, the server's delete filter). */
export const DEMO_NOTES_MARKERS: readonly string[] = [DEMO_NOTES, LEGACY_DEMO_NOTES];
/** Appended to the demo goal's name. */
export const DEMO_GOAL_SUFFIX = " (Demo)";
/** localStorage key holding the JSON array of demo budget ids. */
export const DEMO_BUDGET_IDS_KEY = "moneypilot:demo-budget-ids";

/** Months of history generated, counting the current one. */
export const DEMO_MONTHS = 3;

// ─── Category resolution ───────────────────────────────────

type DemoCategoryKey =
  | "food"
  | "transport"
  | "shopping"
  | "salary"
  | "entertainment"
  | "bills"
  | "health"
  | "others";

const DEFAULT_CATEGORY: Record<DemoCategoryKey, { id: string; name: string }> = {
  food: { id: "cat-food", name: "Food" },
  transport: { id: "cat-transport", name: "Transport" },
  shopping: { id: "cat-shopping", name: "Shopping" },
  salary: { id: "cat-salary", name: "Salary" },
  entertainment: { id: "cat-entertainment", name: "Entertainment" },
  bills: { id: "cat-bills", name: "Bills" },
  health: { id: "cat-health", name: "Health" },
  others: { id: "cat-others", name: "Others" },
};

/**
 * The id of the user's category for a demo category: the default id if it still exists, else a
 * category with the default's name, else "Others", else the first category. A user may have
 * deleted or renamed defaults, and a row pointing at a missing category would show as unknown.
 */
function resolveCategory(categories: Category[], key: DemoCategoryKey): string {
  const find = (def: { id: string; name: string }) =>
    categories.find((c) => c.id === def.id) ??
    categories.find((c) => c.name.trim().toLowerCase() === def.name.toLowerCase());
  return (
    find(DEFAULT_CATEGORY[key])?.id ??
    find(DEFAULT_CATEGORY.others)?.id ??
    categories[0]?.id ??
    DEFAULT_CATEGORY[key].id
  );
}

// ─── Templates ─────────────────────────────────────────────

interface Template {
  /** Day of month, 1-28 (so it exists in every month). */
  day: number;
  title: string;
  /** Typical amount in ৳; each month is varied deterministically around it. */
  amount: number;
  type: Transaction["type"];
  category: DemoCategoryKey;
  /** false = the same amount every month (rent, salary, fixed bills). */
  vary?: boolean;
}

const TEMPLATES: Template[] = [
  { day: 1, title: "Salary - Monthly", amount: 65000, type: "income", category: "salary", vary: false },
  { day: 3, title: "House rent", amount: 18000, type: "expense", category: "bills", vary: false },
  { day: 4, title: "Shwapno groceries", amount: 2900, type: "expense", category: "food" },
  { day: 6, title: "Pathao ride", amount: 220, type: "expense", category: "transport" },
  { day: 7, title: "Grameenphone mobile recharge", amount: 599, type: "expense", category: "bills", vary: false },
  { day: 8, title: "Foodpanda order", amount: 650, type: "expense", category: "food" },
  { day: 9, title: "Agora groceries", amount: 3800, type: "expense", category: "food" },
  { day: 10, title: "DESCO electricity bill", amount: 2200, type: "expense", category: "bills" },
  { day: 11, title: "Uber ride", amount: 480, type: "expense", category: "transport" },
  { day: 12, title: "Titas gas bill", amount: 1050, type: "expense", category: "bills", vary: false },
  { day: 13, title: "bKash send money - family", amount: 5000, type: "transfer", category: "others", vary: false },
  { day: 14, title: "Foodpanda order", amount: 780, type: "expense", category: "food" },
  { day: 15, title: "Link3 internet bill", amount: 1300, type: "expense", category: "bills", vary: false },
  { day: 16, title: "Pathao ride", amount: 180, type: "expense", category: "transport" },
  { day: 17, title: "Daraz order", amount: 2400, type: "expense", category: "shopping" },
  { day: 18, title: "Shwapno groceries", amount: 3300, type: "expense", category: "food" },
  { day: 20, title: "Uber ride", amount: 350, type: "expense", category: "transport" },
  { day: 21, title: "Foodpanda order", amount: 550, type: "expense", category: "food" },
  { day: 22, title: "bKash cash out", amount: 3000, type: "transfer", category: "others", vary: false },
  { day: 23, title: "Agora groceries", amount: 3500, type: "expense", category: "food" },
  { day: 24, title: "Square Pharmacy", amount: 850, type: "expense", category: "health" },
  { day: 25, title: "Star Cineplex tickets", amount: 1200, type: "expense", category: "entertainment" },
  { day: 26, title: "Robi mobile recharge", amount: 299, type: "expense", category: "bills", vary: false },
  { day: 27, title: "Pathao ride", amount: 260, type: "expense", category: "transport" },
  { day: 28, title: "Foodpanda order", amount: 720, type: "expense", category: "food" },
];

/** Deterministic spread of -10%..+10% (no randomness, so output is stable and testable). */
function varied(base: number, seed: number): number {
  const pct = ((seed * 37) % 21) - 10;
  return Math.max(10, Math.round((base * (1 + pct / 100)) / 10) * 10);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

// ─── Generator ─────────────────────────────────────────────

export interface DemoBudgetInput {
  category: string; // category id or "overall"
  amount: number;
  month: string; // YYYY-MM
}

export interface DemoData {
  transactions: Transaction[];
  /** Only (category, month) pairs the user has no budget for. */
  budgets: DemoBudgetInput[];
  goal: Omit<SavingsGoal, "id">;
}

export interface DemoDataOptions {
  /** Local "YYYY-MM-DD"; defaults to today. No transaction is dated after it. */
  today?: string;
  categories: Category[];
  existingBudgets?: Pick<Budget, "category" | "month">[];
  /** Row id factory; defaults to crypto.randomUUID (tests inject a counter). */
  newId?: () => string;
}

/** First day of the oldest generated month, for `today`. */
export function demoRangeStart(today: string): string {
  return `${addMonthsToKey(parseLocalDate(today), -(DEMO_MONTHS - 1))}-01`;
}

export function generateDemoData(opts: DemoDataOptions): DemoData {
  const today = opts.today ?? todayLocal();
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const todayDate = parseLocalDate(today);
  if (Number.isNaN(todayDate.getTime())) throw new RangeError(`Invalid date: ${today}`);
  const resolved = Object.fromEntries(
    (Object.keys(DEFAULT_CATEGORY) as DemoCategoryKey[]).map((k) => [k, resolveCategory(opts.categories, k)])
  ) as Record<DemoCategoryKey, string>;

  const transactions: Transaction[] = [];
  for (let offset = DEMO_MONTHS - 1; offset >= 0; offset--) {
    const month = addMonthsToKey(todayDate, -offset);
    TEMPLATES.forEach((tpl, i) => {
      const date = `${month}-${pad2(tpl.day)}`;
      if (date > today) return; // never in the future
      transactions.push({
        id: newId(),
        title: tpl.title,
        amount: tpl.vary === false ? tpl.amount : varied(tpl.amount, (DEMO_MONTHS - offset) * 100 + i),
        type: tpl.type,
        category: resolved[tpl.category],
        date,
        notes: DEMO_NOTES,
      });
    });
  }
  // Newest first, like the rest of the app's transaction list.
  transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const month = monthKey(todayDate);
  const have = new Set((opts.existingBudgets ?? []).map((b) => `${b.category}|${b.month}`));
  const budgets = [
    { category: "overall", amount: 50000, month },
    { category: resolved.food, amount: 18000, month },
  ].filter((b) => !have.has(`${b.category}|${b.month}`));

  const goal: Omit<SavingsGoal, "id"> = {
    name: `Cox's Bazar trip${DEMO_GOAL_SUFFIX}`,
    targetAmount: 60000,
    savedAmount: 18000,
    color: "#3b82f6",
    icon: "🏖️",
    deadline: addMonthsClamped(today, 4),
  };

  return { transactions, budgets, goal };
}

// ─── Detection and removal selection ───────────────────────

export function isDemoTransaction(t: { notes?: string | null }): boolean {
  return typeof t.notes === "string" && DEMO_NOTES_MARKERS.includes(t.notes.trim());
}

export function isDemoGoal(g: { name?: string | null }): boolean {
  return typeof g.name === "string" && g.name.endsWith(DEMO_GOAL_SUFFIX);
}

export interface DemoSelection {
  transactionIds: string[];
  goalIds: string[];
  budgetIds: string[];
  /** Number of demo rows found; > 0 means the "viewing demo data" banner shows. */
  total: number;
}

/**
 * The rows "Remove demo data" deletes: marked transactions, the marked goal, and the remembered
 * budget ids that still exist. Anything else is left alone.
 */
export function selectDemoRows(
  state: {
    transactions: Pick<Transaction, "id" | "notes">[];
    savingsGoals: Pick<SavingsGoal, "id" | "name">[];
    budgets: Pick<Budget, "id">[];
  },
  trackedBudgetIds: readonly string[]
): DemoSelection {
  const tracked = new Set(trackedBudgetIds);
  const transactionIds = state.transactions.filter(isDemoTransaction).map((t) => t.id);
  const goalIds = state.savingsGoals.filter(isDemoGoal).map((g) => g.id);
  const budgetIds = state.budgets.filter((b) => tracked.has(b.id)).map((b) => b.id);
  return {
    transactionIds,
    goalIds,
    budgetIds,
    total: transactionIds.length + goalIds.length + budgetIds.length,
  };
}

/** The remembered budget ids left after a removal confirmed by the server. */
export function remainingBudgetIds(remembered: readonly string[], removedBudgetIds: readonly string[]): string[] {
  const gone = new Set(removedBudgetIds);
  return remembered.filter((id) => !gone.has(id));
}

// ─── Remembered budget ids (localStorage, always try/catch) ─

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // blocked (private mode, disabled cookies)
  }
}

export function readDemoBudgetIds(storage: StorageLike | null = defaultStorage()): string[] {
  try {
    const raw = storage?.getItem(DEMO_BUDGET_IDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Replaces the remembered ids; an empty list removes the key. */
export function writeDemoBudgetIds(ids: readonly string[], storage: StorageLike | null = defaultStorage()): void {
  try {
    if (!storage) return;
    if (ids.length === 0) storage.removeItem(DEMO_BUDGET_IDS_KEY);
    else storage.setItem(DEMO_BUDGET_IDS_KEY, JSON.stringify(ids));
  } catch {
    // Storage full or blocked: the budgets simply stay if the ids cannot be remembered.
  }
}
